//! The UDP sockets every guest connection shares, and the addresses guests can try to
//! reach them at: the main one on the interface with the default route (with the public
//! address the router gives it), and one on each other address of this machine, such as
//! IPv6 or a VPN like Tailscale.

use std::future::poll_fn;
use std::io;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::Mutex;
use std::task::Poll;
use std::time::{Duration, Instant};

use couchwarp_protocol::signal::IceServer;

use anyhow::{Context, Result};
use str0m::Candidate;
use tokio::io::ReadBuf;
use tracing::{debug, info, warn};

use crate::stun;
use crate::turn::{self, Allocation, Message, Received, Relay};

const STUN_TIMEOUT: Duration = Duration::from_millis(800);
const STUN_ATTEMPTS: usize = 3;
/// Other addresses offered beyond the main one. Virtual adapters can be many; each address
/// is one more pair for every guest to try.
const MAX_OTHER_ADDRESSES: usize = 6;

pub struct Endpoint {
    /// The main socket first.
    pub sockets: Vec<UdpSocket>,
    /// The main address, the public one when the router translates it, then the others.
    pub candidates: Vec<Candidate>,
}

/// Binds the main socket on `port` (0 picks a free one), then one socket on a free port on
/// each other usable address.
pub fn open_endpoint(port: u16, stun_server: &str) -> Result<Endpoint> {
    let ip = default_route_ip().context("no network connection")?;
    let socket = UdpSocket::bind(SocketAddr::new(ip, port))
        .with_context(|| format!("cannot open UDP port {port} on {ip}"))?;
    let local = socket.local_addr()?;
    let mut candidates = vec![Candidate::host(local, "udp")?];

    match public_address(&socket, stun_server) {
        Some(public) if public != local => {
            info!(%public, "public address found");
            candidates.push(Candidate::server_reflexive(public, local, "udp")?);
        }
        Some(_) => info!("this machine has a public address"),
        None => warn!("no answer from {stun_server}: only guests on this network can connect"),
    }

    let mut sockets = vec![socket];
    for other in other_addresses(ip) {
        match UdpSocket::bind(SocketAddr::new(other, 0)) {
            Ok(socket) => {
                let address = socket.local_addr()?;
                match Candidate::host(address, "udp") {
                    Ok(candidate) => {
                        debug!(%address, "also listening here");
                        candidates.push(candidate);
                        sockets.push(socket);
                    }
                    Err(error) => debug!(%address, %error, "address left out"),
                }
            }
            Err(error) => debug!(%other, %error, "address left out"),
        }
    }
    Ok(Endpoint {
        sockets,
        candidates,
    })
}

/// The address the system would send from to reach the Internet. Connecting a UDP
/// socket sends nothing; it only asks the routing table.
fn default_route_ip() -> Result<IpAddr> {
    let probe = UdpSocket::bind("0.0.0.0:0")?;
    probe.connect("1.1.1.1:53")?;
    Ok(probe.local_addr()?.ip())
}

/// This machine's other addresses a guest might reach: not the main one, not loopback,
/// not link-local (which needs an interface name to be used).
fn other_addresses(main: IpAddr) -> Vec<IpAddr> {
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    let mut found: Vec<IpAddr> = interfaces
        .into_iter()
        .map(|interface| interface.ip())
        .filter(|ip| *ip != main && usable(*ip))
        .collect();
    found.sort_by_key(|ip| (ip.is_ipv6(), *ip));
    found.dedup();
    found.truncate(MAX_OTHER_ADDRESSES);
    found
}

fn usable(ip: IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match ip {
        IpAddr::V4(v4) => !v4.is_link_local(),
        // fe80::/10
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) != 0xfe80,
    }
}

fn public_address(socket: &UdpSocket, stun_server: &str) -> Option<SocketAddr> {
    let server = stun_server
        .to_socket_addrs()
        .ok()?
        .find(SocketAddr::is_ipv4)?;
    socket.set_read_timeout(Some(STUN_TIMEOUT)).ok()?;
    let mut buffer = [0u8; 512];
    for _ in 0..STUN_ATTEMPTS {
        let transaction: stun::TransactionId = std::array::from_fn(|_| fastrand::u8(..));
        socket
            .send_to(&stun::binding_request(transaction), server)
            .ok()?;
        while let Ok((length, from)) = socket.recv_from(&mut buffer) {
            if from == server
                && let Some(address) = stun::mapped_address(&buffer[..length], transaction)
            {
                return Some(address);
            }
        }
    }
    None
}

/// Asks the room's TURN server for a relay address, from the main socket. None when the
/// server has no relay or it does not answer: guests then reach the host directly only.
pub fn allocate_relay(socket: &UdpSocket, servers: &[IceServer]) -> Option<Relay> {
    let (server, username, password) = servers.iter().find_map(|server| {
        let url = server.urls.iter().find_map(|url| turn::udp_server(url))?;
        Some((url, server.username.clone()?, server.credential.clone()?))
    })?;
    let server = server
        .to_socket_addrs()
        .ok()?
        .find(|address| address.is_ipv4() == socket.local_addr().is_ok_and(|a| a.is_ipv4()))?;
    let mut relay = Relay::new(server, username, password);
    socket.set_read_timeout(Some(STUN_TIMEOUT)).ok()?;
    let mut buffer = [0u8; 1500];
    let mut request = relay.allocate();
    let mut sent = 0;
    while sent < STUN_ATTEMPTS * 2 {
        socket.send_to(&request, server).ok()?;
        sent += 1;
        let Ok((length, from)) = socket.recv_from(&mut buffer) else {
            continue;
        };
        let answer = (from == server)
            .then(|| Message::parse(&buffer[..length]))
            .flatten();
        match answer.and_then(|answer| relay.on_allocate(&answer, Instant::now())) {
            Some(Allocation::Retry(next)) => request = next,
            Some(Allocation::Ready(relayed)) => {
                info!(%relayed, "relay address kept, for guests who cannot reach this network");
                return Some(relay);
            }
            None => {}
        }
    }
    warn!(%server, "the relay did not answer: guests reach this computer directly only");
    None
}

/// The open sockets, each with the address it listens on, and the relay when there is one.
pub struct Sockets {
    list: Vec<(SocketAddr, tokio::net::UdpSocket)>,
    /// Packets from and to the relay address go through the TURN server, on the main socket.
    relay: Option<(SocketAddr, Mutex<Relay>)>,
}

impl Sockets {
    pub fn new(sockets: Vec<UdpSocket>, relay: Option<Relay>) -> io::Result<Self> {
        let list = sockets
            .into_iter()
            .map(|socket| {
                socket.set_nonblocking(true)?;
                let address = socket.local_addr()?;
                Ok((address, tokio::net::UdpSocket::from_std(socket)?))
            })
            .collect::<io::Result<_>>()?;
        let relay = relay.and_then(|relay| Some((relay.relayed?, Mutex::new(relay))));
        Ok(Self { list, relay })
    }

    /// Keeps the relay's allocation and permissions alive; cheap when nothing is due.
    pub fn keep_relay(&self) {
        let Some((_, relay)) = &self.relay else {
            return;
        };
        let mut relay = relay.lock().expect("never poisoned");
        let server = relay.server;
        for packet in relay.tick(Instant::now()) {
            self.send_to_relay(server, &packet);
        }
    }

    fn send_to_relay(&self, server: SocketAddr, packet: &[u8]) {
        if let Some((_, socket)) = self.list.first()
            && let Err(error) = socket.try_send_to(packet, server)
        {
            debug!(%error, "packet to the relay lost");
        }
    }

    /// The main socket's address.
    pub fn main_address(&self) -> Option<SocketAddr> {
        self.list.first().map(|(address, _)| *address)
    }

    /// Sends from the socket at `from`, or from the main one if none is there; from the
    /// relay address, through the TURN server. A send that would block is a lost packet,
    /// which WebRTC recovers from.
    pub fn send(&self, from: SocketAddr, to: SocketAddr, contents: &[u8]) -> io::Result<usize> {
        if let Some((relayed, relay)) = &self.relay
            && *relayed == from
        {
            let mut relay = relay.lock().expect("never poisoned");
            let server = relay.server;
            for packet in relay.send(to, contents, Instant::now()) {
                self.send_to_relay(server, &packet);
            }
            return Ok(contents.len());
        }
        let socket = self
            .list
            .iter()
            .find(|(address, _)| *address == from)
            .or_else(|| self.list.first())
            .map(|(_, socket)| socket)
            .ok_or_else(|| io::Error::other("no socket"))?;
        socket.try_send_to(contents, to)
    }

    /// The next datagram on any socket: its length, where it came from, and the address
    /// of the socket that received it. A guest's packet through the relay comes out as if
    /// it reached the relay address; the relay's own answers are handled here.
    pub async fn recv(&self, buffer: &mut [u8]) -> io::Result<(usize, SocketAddr, SocketAddr)> {
        poll_fn(|context| {
            for (index, (address, socket)) in self.list.iter().enumerate() {
                loop {
                    let mut read = ReadBuf::new(buffer);
                    match socket.poll_recv_from(context, &mut read) {
                        Poll::Ready(Ok(source)) => {
                            let length = read.filled().len();
                            if index == 0 {
                                match self.unwrap_relayed(buffer, length, source) {
                                    FromRelay::Guest(found) => return Poll::Ready(Ok(found)),
                                    // The relay's own business: read the next datagram.
                                    FromRelay::Handled => continue,
                                    FromRelay::NotRelay => {}
                                }
                            }
                            return Poll::Ready(Ok((length, source, *address)));
                        }
                        // One socket failing (an interface gone) must not end the game.
                        Poll::Ready(Err(error)) if index > 0 => {
                            debug!(%address, %error, "datagram not read");
                        }
                        Poll::Ready(Err(error)) => return Poll::Ready(Err(error)),
                        Poll::Pending => {}
                    }
                    break;
                }
            }
            Poll::Pending
        })
        .await
    }

    /// Reads a datagram that may come from the TURN server: a guest's packet is moved to
    /// the start of `buffer`.
    fn unwrap_relayed(&self, buffer: &mut [u8], length: usize, source: SocketAddr) -> FromRelay {
        let Some((relayed, relay)) = self.relay.as_ref() else {
            return FromRelay::NotRelay;
        };
        let mut relay = relay.lock().expect("never poisoned");
        if source != relay.server {
            return FromRelay::NotRelay;
        }
        let server = relay.server;
        let (start, size, peer) = match relay.receive(&buffer[..length], Instant::now()) {
            Received::Data { peer, data } => (
                data.as_ptr() as usize - buffer.as_ptr() as usize,
                data.len(),
                peer,
            ),
            Received::Send(packets) => {
                for packet in packets {
                    self.send_to_relay(server, &packet);
                }
                return FromRelay::Handled;
            }
            Received::Nothing => return FromRelay::Handled,
        };
        buffer.copy_within(start..start + size, 0);
        FromRelay::Guest((size, peer, *relayed))
    }
}

/// What a datagram on the main socket was, as far as the relay is concerned.
enum FromRelay {
    NotRelay,
    /// An answer or a refresh for the relay itself.
    Handled,
    /// A guest's packet through the relay: its length, the guest, the relay address.
    Guest((usize, SocketAddr, SocketAddr)),
}

#[cfg(test)]
mod tests {
    use std::net::{Ipv4Addr, Ipv6Addr};

    use super::*;

    #[test]
    fn loopback_and_link_local_addresses_are_left_out() {
        assert!(!usable(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(!usable(IpAddr::V4(Ipv4Addr::new(169, 254, 3, 4))));
        assert!(!usable(IpAddr::V6(Ipv6Addr::LOCALHOST)));
        assert!(!usable("fe80::1".parse().unwrap()));
        assert!(usable(IpAddr::V4(Ipv4Addr::new(100, 86, 206, 93))));
        assert!(usable("2a01:cb00::1".parse().unwrap()));
    }

    /// A TURN server on this machine that grants an allocation after one challenge, then
    /// relays between the host and one guest socket.
    fn fake_turn(guest: SocketAddr) -> (SocketAddr, std::thread::JoinHandle<()>) {
        use crate::turn::{Message, encode, encode_xor_address};
        let server = UdpSocket::bind("127.0.0.1:0").unwrap();
        let relay_port = UdpSocket::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let relayed = relay_port.local_addr().unwrap();
        let thread = std::thread::spawn(move || {
            let mut buffer = [0u8; 1500];
            let mut host = None;
            relay_port.set_nonblocking(true).unwrap();
            server
                .set_read_timeout(Some(Duration::from_millis(20)))
                .unwrap();
            for _ in 0..60 {
                if let Ok((length, from)) = server.recv_from(&mut buffer) {
                    host = Some(from);
                    let message = Message::parse(&buffer[..length]).unwrap();
                    let reply = match message.kind {
                        // Allocate: a challenge first, then the relay address.
                        0x0003 if length < 40 => Some(encode(
                            0x0113,
                            message.transaction,
                            &[(0x0009, &[0, 0, 4, 1]), (0x0014, b"test"), (0x0015, b"n")],
                            None,
                        )),
                        0x0003 => Some(encode(
                            0x0103,
                            message.transaction,
                            &[(0x0016, &encode_xor_address(relayed, message.transaction))],
                            None,
                        )),
                        0x0008 => Some(encode(0x0108, message.transaction, &[], None)),
                        // A Send indication: its data goes on to the guest from the relay port.
                        0x0016 => {
                            let data = &buffer[length - 8..length - 3];
                            relay_port.send_to(data, guest).unwrap();
                            None
                        }
                        _ => None,
                    };
                    if let Some(reply) = reply {
                        server.send_to(&reply, from).unwrap();
                    }
                }
                if let (Ok((length, from)), Some(host)) = (relay_port.recv_from(&mut buffer), host)
                {
                    let transaction = [5; 12];
                    let data = encode(
                        0x0017,
                        transaction,
                        &[
                            (0x0012, &encode_xor_address(from, transaction)),
                            (0x0013, &buffer[..length]),
                        ],
                        None,
                    );
                    server.send_to(&data, host).unwrap();
                }
            }
        });
        (address, thread)
    }

    #[tokio::test]
    async fn guests_reach_the_host_through_its_relay_and_back() {
        let guest = UdpSocket::bind("127.0.0.1:0").unwrap();
        guest
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let (server, turn) = fake_turn(guest.local_addr().unwrap());
        let main = UdpSocket::bind("127.0.0.1:0").unwrap();
        let servers = [IceServer {
            urls: vec![format!("turn:{server}?transport=udp")],
            username: Some("user".into()),
            credential: Some("secret".into()),
        }];
        let relay = allocate_relay(&main, &servers).expect("a relay address");
        let relayed = relay.relayed.unwrap();
        let sockets = Sockets::new(vec![main], Some(relay)).unwrap();
        // A fresh socket is writable once the runtime has looked at it.
        tokio::time::sleep(Duration::from_millis(20)).await;

        sockets
            .send(relayed, guest.local_addr().unwrap(), b"hello")
            .unwrap();
        let mut buffer = [0u8; 64];
        let (length, from) = guest.recv_from(&mut buffer).unwrap();
        assert_eq!((&buffer[..length], from), (&b"hello"[..], relayed));

        guest.send_to(b"world", relayed).unwrap();
        let (length, source, local) = sockets.recv(&mut buffer).await.unwrap();
        assert_eq!(&buffer[..length], b"world");
        assert_eq!((source, local), (guest.local_addr().unwrap(), relayed));
        drop(sockets);
        turn.join().unwrap();
    }

    #[tokio::test]
    async fn a_datagram_on_any_socket_is_read_with_its_address() {
        let sockets = Sockets::new(
            vec![
                UdpSocket::bind("127.0.0.1:0").unwrap(),
                UdpSocket::bind("127.0.0.1:0").unwrap(),
            ],
            None,
        )
        .unwrap();
        let second = sockets.list[1].0;
        let sender = UdpSocket::bind("127.0.0.1:0").unwrap();
        sender.send_to(b"hello", second).unwrap();
        let mut buffer = [0u8; 16];
        let (length, source, local) = sockets.recv(&mut buffer).await.unwrap();
        assert_eq!(&buffer[..length], b"hello");
        assert_eq!(source, sender.local_addr().unwrap());
        assert_eq!(local, second);
    }
}
