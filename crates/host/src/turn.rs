//! Just enough TURN (RFC 8656) for the host to keep a relay address: from a network that
//! blocks UDP from outside (some offices, some mobile networks), guests reach the host
//! through the relay. ICE prefers direct paths, so the relay only carries the game when
//! nothing else works.
//!
//! The codec here does no I/O: [`Relay`] builds the messages to send to the TURN server
//! and reads its answers; `net.rs` moves the bytes.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::{Duration, Instant};

use hmac::{Hmac, Mac};
use md5::{Digest, Md5};
use sha1::Sha1;

const MAGIC_COOKIE: u32 = 0x2112_A442;
const HEADER_LEN: usize = 20;

const ALLOCATE_REQUEST: u16 = 0x0003;
const ALLOCATE_SUCCESS: u16 = 0x0103;
const ALLOCATE_ERROR: u16 = 0x0113;
const REFRESH_REQUEST: u16 = 0x0004;
const REFRESH_ERROR: u16 = 0x0114;
const SEND_INDICATION: u16 = 0x0016;
const DATA_INDICATION: u16 = 0x0017;
const CREATE_PERMISSION_REQUEST: u16 = 0x0008;
const CREATE_PERMISSION_ERROR: u16 = 0x0118;

const USERNAME: u16 = 0x0006;
const MESSAGE_INTEGRITY: u16 = 0x0008;
const ERROR_CODE: u16 = 0x0009;
const LIFETIME: u16 = 0x000D;
const XOR_PEER_ADDRESS: u16 = 0x0012;
const DATA: u16 = 0x0013;
const REALM: u16 = 0x0014;
const NONCE: u16 = 0x0015;
const XOR_RELAYED_ADDRESS: u16 = 0x0016;
const REQUESTED_TRANSPORT: u16 = 0x0019;

/// UDP, in REQUESTED-TRANSPORT.
const UDP: u8 = 17;
/// "Unauthenticated" and "stale nonce": both answered by asking again with the new nonce.
const UNAUTHENTICATED: u16 = 401;
const STALE_NONCE: u16 = 438;
/// Permissions last five minutes; they are renewed a minute early.
const PERMISSION_EVERY: Duration = Duration::from_secs(4 * 60);

pub type TransactionId = [u8; 12];

/// A STUN message read from the wire: its type, transaction and attributes.
#[derive(Debug)]
pub struct Message<'a> {
    pub kind: u16,
    pub transaction: TransactionId,
    attributes: Vec<(u16, &'a [u8])>,
}

impl<'a> Message<'a> {
    /// Reads a STUN message, or None if `packet` is not one (game traffic shares the port).
    pub fn parse(packet: &'a [u8]) -> Option<Self> {
        if packet.len() < HEADER_LEN
            || packet[0] & 0xC0 != 0
            || packet[4..8] != MAGIC_COOKIE.to_be_bytes()
        {
            return None;
        }
        let length = usize::from(u16::from_be_bytes([packet[2], packet[3]]));
        let mut rest = packet.get(HEADER_LEN..HEADER_LEN + length)?;
        let mut attributes = Vec::new();
        while rest.len() >= 4 {
            let kind = u16::from_be_bytes([rest[0], rest[1]]);
            let size = usize::from(u16::from_be_bytes([rest[2], rest[3]]));
            attributes.push((kind, rest.get(4..4 + size)?));
            rest = rest.get(4 + size.next_multiple_of(4)..).unwrap_or_default();
        }
        Some(Self {
            kind: u16::from_be_bytes([packet[0], packet[1]]),
            transaction: packet[8..20].try_into().ok()?,
            attributes,
        })
    }

    fn attribute(&self, kind: u16) -> Option<&'a [u8]> {
        self.attributes
            .iter()
            .find(|(found, _)| *found == kind)
            .map(|(_, value)| *value)
    }

    fn text(&self, kind: u16) -> Option<String> {
        self.attribute(kind)
            .and_then(|value| String::from_utf8(value.to_vec()).ok())
    }

    fn error_code(&self) -> Option<u16> {
        let value = self.attribute(ERROR_CODE)?;
        Some(u16::from(*value.get(2)? & 0x07) * 100 + u16::from(*value.get(3)?))
    }

    fn address(&self, kind: u16) -> Option<SocketAddr> {
        decode_xor_address(self.attribute(kind)?, self.transaction)
    }

    fn lifetime(&self) -> Option<Duration> {
        let value: [u8; 4] = self.attribute(LIFETIME)?.try_into().ok()?;
        Some(Duration::from_secs(u64::from(u32::from_be_bytes(value))))
    }
}

/// Writes a STUN message; with `key`, it ends with MESSAGE-INTEGRITY (HMAC-SHA1).
pub fn encode(
    kind: u16,
    transaction: TransactionId,
    attributes: &[(u16, &[u8])],
    key: Option<&[u8]>,
) -> Vec<u8> {
    let mut body = Vec::new();
    for (attribute, value) in attributes {
        body.extend(attribute.to_be_bytes());
        body.extend((value.len() as u16).to_be_bytes());
        body.extend(*value);
        body.resize(body.len().next_multiple_of(4), 0);
    }
    let integrity_len = if key.is_some() { 24 } else { 0 };
    let mut message = Vec::with_capacity(HEADER_LEN + body.len() + integrity_len);
    message.extend(kind.to_be_bytes());
    message.extend(((body.len() + integrity_len) as u16).to_be_bytes());
    message.extend(MAGIC_COOKIE.to_be_bytes());
    message.extend(transaction);
    message.extend(body);
    if let Some(key) = key {
        // The HMAC covers everything before it, with a length that already counts it.
        let mut mac = Hmac::<Sha1>::new_from_slice(key).expect("HMAC takes keys of any size");
        mac.update(&message);
        message.extend(MESSAGE_INTEGRITY.to_be_bytes());
        message.extend(20u16.to_be_bytes());
        message.extend(mac.finalize().into_bytes());
    }
    message
}

/// The long-term credential key: MD5 of `username:realm:password`.
pub fn long_term_key(username: &str, realm: &str, password: &str) -> Vec<u8> {
    Md5::digest(format!("{username}:{realm}:{password}")).to_vec()
}

pub fn encode_xor_address(address: SocketAddr, transaction: TransactionId) -> Vec<u8> {
    let cookie = MAGIC_COOKIE.to_be_bytes();
    let port = address.port() ^ (MAGIC_COOKIE >> 16) as u16;
    let mut value = vec![0];
    match address.ip() {
        IpAddr::V4(ip) => {
            value.push(0x01);
            value.extend(port.to_be_bytes());
            value.extend(
                ip.octets()
                    .iter()
                    .zip(cookie)
                    .map(|(byte, mask)| byte ^ mask),
            );
        }
        IpAddr::V6(ip) => {
            value.push(0x02);
            value.extend(port.to_be_bytes());
            let mask = cookie.iter().chain(&transaction);
            value.extend(ip.octets().iter().zip(mask).map(|(byte, mask)| byte ^ mask));
        }
    }
    value
}

fn decode_xor_address(value: &[u8], transaction: TransactionId) -> Option<SocketAddr> {
    let cookie = MAGIC_COOKIE.to_be_bytes();
    let port = u16::from_be_bytes([value.get(2)? ^ cookie[0], value.get(3)? ^ cookie[1]]);
    let ip = match value.get(1)? {
        0x01 => {
            let bytes: [u8; 4] = value.get(4..8)?.try_into().ok()?;
            IpAddr::V4(Ipv4Addr::from(std::array::from_fn(|i| {
                bytes[i] ^ cookie[i]
            })))
        }
        0x02 => {
            let bytes: [u8; 16] = value.get(4..20)?.try_into().ok()?;
            let mask: Vec<u8> = cookie.iter().chain(&transaction).copied().collect();
            IpAddr::V6(Ipv6Addr::from(std::array::from_fn(|i| bytes[i] ^ mask[i])))
        }
        _ => return None,
    };
    Some(SocketAddr::new(ip, port))
}

fn new_transaction() -> TransactionId {
    std::array::from_fn(|_| fastrand::u8(..))
}

/// Where an allocation stands, from the first request to a relay address.
#[derive(Debug, PartialEq, Eq)]
pub enum Allocation {
    /// Send this next (the request again, with credentials).
    Retry(Vec<u8>),
    /// The relay address the TURN server keeps for this host.
    Ready(SocketAddr),
}

/// One allocation on a TURN server: the relay address, the credentials, the permissions
/// for each guest's address, and when each needs renewing.
#[derive(Debug)]
pub struct Relay {
    pub server: SocketAddr,
    username: String,
    password: String,
    realm: String,
    nonce: String,
    key: Vec<u8>,
    pub relayed: Option<SocketAddr>,
    refresh_at: Instant,
    permissions: HashMap<IpAddr, Instant>,
    /// The request the server last answered "stale nonce" or "unauthenticated" to, if any.
    pending: HashMap<TransactionId, u16>,
}

impl Relay {
    pub fn new(server: SocketAddr, username: String, password: String) -> Self {
        Self {
            server,
            username,
            password,
            realm: String::new(),
            nonce: String::new(),
            key: Vec::new(),
            relayed: None,
            refresh_at: Instant::now(),
            permissions: HashMap::new(),
            pending: HashMap::new(),
        }
    }

    /// The first Allocate request, without credentials: the server answers with its realm
    /// and a nonce, and the next one carries them.
    pub fn allocate(&mut self) -> Vec<u8> {
        let transaction = new_transaction();
        self.pending.insert(transaction, ALLOCATE_REQUEST);
        encode(
            ALLOCATE_REQUEST,
            transaction,
            &[(REQUESTED_TRANSPORT, &[UDP, 0, 0, 0])],
            None,
        )
    }

    /// Reads the answer to an Allocate request.
    pub fn on_allocate(&mut self, answer: &Message, now: Instant) -> Option<Allocation> {
        self.pending.remove(&answer.transaction)?;
        match answer.kind {
            ALLOCATE_SUCCESS => {
                let relayed = answer.address(XOR_RELAYED_ADDRESS)?;
                self.relayed = Some(relayed);
                self.refresh_at = now + refresh_after(answer.lifetime());
                Some(Allocation::Ready(relayed))
            }
            ALLOCATE_ERROR if self.learn_nonce(answer) => {
                let transaction = new_transaction();
                self.pending.insert(transaction, ALLOCATE_REQUEST);
                Some(Allocation::Retry(self.signed(
                    ALLOCATE_REQUEST,
                    transaction,
                    &[(REQUESTED_TRANSPORT, &[UDP, 0, 0, 0])],
                )))
            }
            _ => None,
        }
    }

    /// Wraps a packet for `peer` in a Send indication. The first packet to a new address
    /// is preceded by a CreatePermission request, without which the server drops it.
    pub fn send(&mut self, peer: SocketAddr, data: &[u8], now: Instant) -> Vec<Vec<u8>> {
        let mut out = Vec::with_capacity(2);
        if !self.permissions.contains_key(&peer.ip()) {
            out.push(self.permit(peer, now));
        }
        let transaction = new_transaction();
        let address = encode_xor_address(peer, transaction);
        out.push(encode(
            SEND_INDICATION,
            transaction,
            &[(XOR_PEER_ADDRESS, &address), (DATA, data)],
            None,
        ));
        out
    }

    /// Reads a packet from the TURN server: a guest's data (with its address), or an
    /// answer to one of our requests, which may call for sending something again.
    pub fn receive<'a>(&mut self, packet: &'a [u8], now: Instant) -> Received<'a> {
        let Some(message) = Message::parse(packet) else {
            return Received::Nothing;
        };
        if message.kind == DATA_INDICATION {
            return match (message.address(XOR_PEER_ADDRESS), message.attribute(DATA)) {
                (Some(peer), Some(data)) => Received::Data { peer, data },
                _ => Received::Nothing,
            };
        }
        let Some(request) = self.pending.remove(&message.transaction) else {
            return Received::Nothing;
        };
        let rejected = matches!(message.kind, REFRESH_ERROR | CREATE_PERMISSION_ERROR);
        if !rejected || !self.learn_nonce(&message) {
            if request == REFRESH_REQUEST && !rejected {
                self.refresh_at = now + refresh_after(message.lifetime());
            }
            return Received::Nothing;
        }
        // A new nonce: the refused request goes again, with it.
        match request {
            REFRESH_REQUEST => Received::Send(vec![self.refresh(now)]),
            _ => {
                // Permissions are all renewed: which one failed matters less than one trip.
                let addresses: Vec<IpAddr> = self.permissions.keys().copied().collect();
                Received::Send(
                    addresses
                        .into_iter()
                        .map(|ip| self.permit(SocketAddr::new(ip, 0), now))
                        .collect(),
                )
            }
        }
    }

    /// What to send now to keep the allocation and the permissions alive.
    pub fn tick(&mut self, now: Instant) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        if self.relayed.is_some() && now >= self.refresh_at {
            out.push(self.refresh(now));
        }
        let due: Vec<IpAddr> = self
            .permissions
            .iter()
            .filter(|(_, at)| now >= **at)
            .map(|(ip, _)| *ip)
            .collect();
        for ip in due {
            out.push(self.permit(SocketAddr::new(ip, 0), now));
        }
        out
    }

    fn refresh(&mut self, now: Instant) -> Vec<u8> {
        let transaction = new_transaction();
        self.pending.insert(transaction, REFRESH_REQUEST);
        // Asked again later if the answer never comes.
        self.refresh_at = now + Duration::from_secs(30);
        self.signed(REFRESH_REQUEST, transaction, &[])
    }

    fn permit(&mut self, peer: SocketAddr, now: Instant) -> Vec<u8> {
        self.permissions.insert(peer.ip(), now + PERMISSION_EVERY);
        let transaction = new_transaction();
        self.pending.insert(transaction, CREATE_PERMISSION_REQUEST);
        let address = encode_xor_address(peer, transaction);
        self.signed(
            CREATE_PERMISSION_REQUEST,
            transaction,
            &[(XOR_PEER_ADDRESS, &address)],
        )
    }

    /// A request with the credentials: user name, realm, nonce, then the integrity.
    fn signed(
        &self,
        kind: u16,
        transaction: TransactionId,
        attributes: &[(u16, &[u8])],
    ) -> Vec<u8> {
        let mut all: Vec<(u16, &[u8])> = attributes.to_vec();
        all.push((USERNAME, self.username.as_bytes()));
        all.push((REALM, self.realm.as_bytes()));
        all.push((NONCE, self.nonce.as_bytes()));
        encode(kind, transaction, &all, Some(&self.key))
    }

    /// Takes the realm and nonce from a 401 or 438 answer. False for any other error.
    fn learn_nonce(&mut self, answer: &Message) -> bool {
        if !matches!(answer.error_code(), Some(UNAUTHENTICATED | STALE_NONCE)) {
            return false;
        }
        let (Some(realm), Some(nonce)) = (answer.text(REALM), answer.text(NONCE)) else {
            return false;
        };
        self.key = long_term_key(&self.username, &realm, &self.password);
        self.realm = realm;
        self.nonce = nonce;
        true
    }
}

/// What a packet from the TURN server was.
#[derive(Debug, PartialEq, Eq)]
pub enum Received<'a> {
    /// A guest's packet, relayed.
    Data {
        peer: SocketAddr,
        data: &'a [u8],
    },
    /// Send these to the server.
    Send(Vec<Vec<u8>>),
    Nothing,
}

/// Allocations are renewed a minute before they lapse; ten minutes when the server says
/// nothing, the RFC's default.
fn refresh_after(lifetime: Option<Duration>) -> Duration {
    lifetime
        .unwrap_or(Duration::from_secs(600))
        .saturating_sub(Duration::from_secs(60))
        .max(Duration::from_secs(30))
}

/// The first `turn:` server reachable over UDP among `urls`, as `host:port`.
pub fn udp_server(url: &str) -> Option<String> {
    let rest = url.strip_prefix("turn:")?;
    let (address, query) = rest.split_once('?').unwrap_or((rest, ""));
    if !query.is_empty() && !query.contains("transport=udp") {
        return None;
    }
    Some(if address.contains(':') && !address.ends_with(']') {
        address.to_owned()
    } else {
        format!("{address}:3478")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(hex: &str) -> Vec<u8> {
        let hex: String = hex.chars().filter(|c| !c.is_whitespace()).collect();
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    /// RFC 5769, section 2.4: a request with long-term credentials.
    #[test]
    fn signs_like_the_rfc_5769_sample() {
        let expected = bytes(concat!(
            "000100602112a44278ad3433c6ad72c029da412e",
            "00060012e3839ee38388e383aae38383e382afe382b90000",
            "0015001c662f2f3439396b39353464364f4c33346f4c39465354767936347341",
            "0014000b6578616d706c652e6f726700",
            "00080014f67024656dd64a3e02b8e0712e85c9a28ca89666",
        ));
        let transaction: TransactionId = expected[8..20].try_into().unwrap();
        let username = "\u{30de}\u{30c8}\u{30ea}\u{30c3}\u{30af}\u{30b9}";
        let key = long_term_key(username, "example.org", "TheMatrIX");
        let built = encode(
            0x0001,
            transaction,
            &[
                (USERNAME, username.as_bytes()),
                (NONCE, b"f//499k954d6OL34oL9FSTvy64sA"),
                (REALM, b"example.org"),
            ],
            Some(&key),
        );
        assert_eq!(built, expected);
    }

    #[test]
    fn addresses_survive_the_xor_both_ways() {
        let transaction = [9; 12];
        for address in ["192.0.2.1:32853", "[2001:db8::1]:3478"] {
            let address: SocketAddr = address.parse().unwrap();
            let value = encode_xor_address(address, transaction);
            assert_eq!(decode_xor_address(&value, transaction), Some(address));
        }
    }

    /// A server that wants credentials, then grants an allocation.
    #[test]
    fn allocates_after_the_servers_challenge() {
        let now = Instant::now();
        let mut relay = Relay::new("203.0.113.9:3478".parse().unwrap(), "u".into(), "p".into());
        let first = relay.allocate();
        let first = Message::parse(&first).unwrap();
        let error_value = [0, 0, 4, 1];
        let challenge = encode(
            ALLOCATE_ERROR,
            first.transaction,
            &[(ERROR_CODE, &error_value), (REALM, b"turn"), (NONCE, b"n1")],
            None,
        );
        let Some(Allocation::Retry(second)) =
            relay.on_allocate(&Message::parse(&challenge).unwrap(), now)
        else {
            panic!("the request goes again with credentials");
        };
        let second = Message::parse(&second).unwrap();
        assert_eq!(second.text(REALM).as_deref(), Some("turn"));
        assert!(second.attribute(MESSAGE_INTEGRITY).is_some());

        let relayed: SocketAddr = "198.51.100.4:50000".parse().unwrap();
        let address = encode_xor_address(relayed, second.transaction);
        let granted = encode(
            ALLOCATE_SUCCESS,
            second.transaction,
            &[
                (XOR_RELAYED_ADDRESS, &address),
                (LIFETIME, &600u32.to_be_bytes()),
            ],
            None,
        );
        assert_eq!(
            relay.on_allocate(&Message::parse(&granted).unwrap(), now),
            Some(Allocation::Ready(relayed))
        );
        assert!(relay.tick(now).is_empty());
        assert_eq!(relay.tick(now + Duration::from_secs(541)).len(), 1);
    }

    #[test]
    fn data_goes_out_wrapped_and_comes_back_unwrapped() {
        let now = Instant::now();
        let mut relay = Relay::new("203.0.113.9:3478".parse().unwrap(), "u".into(), "p".into());
        let guest: SocketAddr = "192.0.2.7:61000".parse().unwrap();
        let first = relay.send(guest, b"hello", now);
        assert_eq!(first.len(), 2, "a permission first, then the data");
        assert_eq!(
            Message::parse(&first[0]).unwrap().kind,
            CREATE_PERMISSION_REQUEST
        );
        assert_eq!(relay.send(guest, b"again", now).len(), 1);

        let transaction = [3; 12];
        let address = encode_xor_address(guest, transaction);
        let incoming = encode(
            DATA_INDICATION,
            transaction,
            &[(XOR_PEER_ADDRESS, &address), (DATA, b"from the guest")],
            None,
        );
        assert_eq!(
            relay.receive(&incoming, now),
            Received::Data {
                peer: guest,
                data: b"from the guest"
            }
        );
        assert_eq!(relay.tick(now + PERMISSION_EVERY).len(), 1);
    }

    #[test]
    fn game_traffic_and_truncated_packets_are_not_stun() {
        assert!(Message::parse(&[0x80; 40]).is_none());
        let message = encode(DATA_INDICATION, [1; 12], &[(DATA, b"abc")], None);
        for end in 0..message.len() {
            let _ = Message::parse(&message[..end]);
        }
    }

    #[test]
    fn finds_the_udp_server_among_the_urls() {
        assert_eq!(
            udp_server("turn:turn.cloudflare.com:3478?transport=udp").as_deref(),
            Some("turn.cloudflare.com:3478")
        );
        assert_eq!(
            udp_server("turn:turn.cloudflare.com:80?transport=tcp"),
            None
        );
        assert_eq!(udp_server("turns:turn.cloudflare.com:443"), None);
        assert_eq!(
            udp_server("turn:relay.example").as_deref(),
            Some("relay.example:3478")
        );
    }
}
