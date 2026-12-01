//! H.264 on the graphics card under Linux (VA-API: Intel, AMD, and NVIDIA through
//! nvidia-vaapi-driver), by an `ffmpeg` process fed raw pictures on a pipe. A process
//! rather than a library: a computer without ffmpeg or without a VA-API driver still runs
//! the host, in software (OpenH264), as the sound already relies on `parec`.
//!
//! ffmpeg cannot be asked for a keyframe or a new bitrate while it runs, so either one
//! starts a fresh process, whose stream opens on a keyframe; restarts are spaced out, and
//! keyframes also come on their own every two seconds.

use std::io::{Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use tracing::debug;

use crate::platform::openh264::Codec;

/// The first render node: the graphics card that drives the screen, nearly always.
const DEVICE: &str = "/dev/dri/renderD128";
/// How long a picture waits to come out before the call returns; it then leaves with the
/// next one.
const OUTPUT_WAIT: Duration = Duration::from_millis(30);
/// Fresh processes at most this often for keyframes, and for bitrate changes.
const KEYFRAME_RESTART: Duration = Duration::from_secs(2);
const BITRATE_RESTART: Duration = Duration::from_secs(5);
/// A new bitrate starts a new process only when it is this far from the current one.
const BITRATE_STEP: f64 = 0.25;
/// Access unit delimiter after a three-byte start code; ffmpeg usually adds a fourth zero.
const AUD: [u8; 4] = [0, 0, 1, 9];
/// Pictures in a row with nothing out before ffmpeg is given up for OpenH264, in seconds.
const SILENCE_SECONDS: u32 = 2;

pub struct VaapiEncoder {
    process: Process,
    size: (usize, usize),
    fps: u32,
    bitrate: u32,
    /// The bitrate asked for and not applied yet, waiting for a restart to be allowed.
    wanted_bitrate: u32,
    started: Instant,
    /// The last picture, to encode again while the window is still.
    last: Vec<u8>,
    /// Pictures given since the last one came out.
    silent: u32,
}

struct Process {
    child: Child,
    input: ChildStdin,
    units: Receiver<Vec<u8>>,
}

impl Drop for Process {
    fn drop(&mut self) {
        // The process may already be gone; either way it must not outlive the encoder.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl VaapiEncoder {
    /// Fails when the machine has no render node or ffmpeg has no VA-API encoder.
    pub fn new(size: (usize, usize), fps: u32, bitrate: u32) -> Result<Self> {
        if !Path::new(DEVICE).exists() {
            bail!("no graphics card render node ({DEVICE})");
        }
        let probe = Command::new("ffmpeg")
            .args(["-hide_banner", "-h", "encoder=h264_vaapi"])
            .output()
            .context("ffmpeg is not installed")?;
        if !String::from_utf8_lossy(&probe.stdout).contains("h264_vaapi") {
            bail!("this ffmpeg has no VA-API H.264 encoder");
        }
        Ok(Self {
            process: Process::start(size, fps, bitrate)?,
            size,
            fps,
            bitrate,
            wanted_bitrate: bitrate,
            started: Instant::now(),
            last: Vec::new(),
            silent: 0,
        })
    }

    fn restart(&mut self) -> Result<()> {
        self.bitrate = self.wanted_bitrate;
        self.process = Process::start(self.size, self.fps, self.bitrate)?;
        self.started = Instant::now();
        Ok(())
    }
}

impl Process {
    fn start((width, height): (usize, usize), fps: u32, bitrate: u32) -> Result<Self> {
        let bits = bitrate.to_string();
        // Two pictures' worth of buffer: the encoder never holds back to smooth the rate.
        let buffer = (bitrate / fps.max(1) * 2).to_string();
        let mut child = Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
            .args(["-f", "rawvideo", "-pix_fmt", "bgra"])
            .args(["-s", &format!("{width}x{height}"), "-r", &fps.to_string()])
            .args(["-i", "pipe:0", "-vaapi_device", DEVICE])
            .args(["-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi"])
            .args([
                "-profile:v",
                "constrained_baseline",
                "-bf",
                "0",
                "-async_depth",
                "1",
            ])
            .args(["-g", &(fps * 2).to_string(), "-rc_mode", "CBR"])
            .args(["-b:v", &bits, "-maxrate", &bits, "-bufsize", &buffer])
            // Parameter sets before every keyframe, and a delimiter before every picture,
            // which is how the reader tells pictures apart.
            .args([
                "-bsf:v",
                "dump_extra=freq=keyframe,h264_metadata=aud=insert",
            ])
            .args(["-flush_packets", "1", "-f", "h264", "pipe:1"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("could not start ffmpeg")?;
        let input = child.stdin.take().context("ffmpeg has no input")?;
        let mut output = child.stdout.take().context("ffmpeg has no output")?;
        let (sender, units) = mpsc::channel();
        std::thread::Builder::new()
            .name("vaapi output".into())
            .spawn(move || {
                let mut pending = Vec::new();
                let mut chunk = vec![0u8; 256 * 1024];
                while let Ok(read) = output.read(&mut chunk) {
                    if read == 0 {
                        break;
                    }
                    pending.extend_from_slice(&chunk[..read]);
                    for unit in split_access_units(&mut pending) {
                        if sender.send(unit).is_err() {
                            return;
                        }
                    }
                }
                debug!("ffmpeg output closed");
            })?;
        Ok(Self {
            child,
            input,
            units,
        })
    }

    /// Pictures finished so far, waiting a little for the first.
    fn collect(&mut self) -> Result<Vec<Vec<u8>>> {
        let mut units = Vec::new();
        match self.units.recv_timeout(OUTPUT_WAIT) {
            Ok(unit) => units.push(unit),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => bail!("ffmpeg stopped encoding"),
        }
        units.extend(self.units.try_iter());
        Ok(units)
    }
}

impl Codec for VaapiEncoder {
    fn encode(
        &mut self,
        bgra: &[u8],
        width: usize,
        height: usize,
        keyframe: bool,
    ) -> Result<Vec<Vec<u8>>> {
        let resized = (width, height) != self.size;
        if resized {
            self.size = (width, height);
        }
        let bitrate_due =
            self.wanted_bitrate != self.bitrate && self.started.elapsed() >= BITRATE_RESTART;
        let keyframe_due = keyframe && self.started.elapsed() >= KEYFRAME_RESTART;
        if resized || bitrate_due || keyframe_due {
            self.restart()?;
        }
        self.last.clear();
        self.last.extend_from_slice(bgra);
        self.process
            .input
            .write_all(bgra)
            .context("ffmpeg took no picture")?;
        let units = self.process.collect()?;
        // A driver that accepts pictures and returns nothing would leave guests on a black
        // screen: after a while, OpenH264 takes over.
        self.silent = if units.is_empty() { self.silent + 1 } else { 0 };
        if self.silent > self.fps * SILENCE_SECONDS {
            bail!("ffmpeg returns no pictures");
        }
        Ok(units)
    }

    fn repeat(&mut self, keyframe: bool) -> Result<Vec<Vec<u8>>> {
        if self.last.is_empty() {
            return Ok(Vec::new());
        }
        let picture = std::mem::take(&mut self.last);
        let (width, height) = self.size;
        self.encode(&picture, width, height, keyframe)
    }

    fn set_bitrate(&mut self, bitrate: u32) -> Result<()> {
        let change = (f64::from(bitrate) - f64::from(self.bitrate)).abs() / f64::from(self.bitrate);
        if change >= BITRATE_STEP {
            self.wanted_bitrate = bitrate;
        }
        Ok(())
    }

    fn name(&self) -> &str {
        "VA-API (ffmpeg)"
    }
}

/// Takes every complete picture out of `stream`: each starts at an access unit delimiter
/// and ends where the next begins. What follows the last delimiter stays for later.
fn split_access_units(stream: &mut Vec<u8>) -> Vec<Vec<u8>> {
    let starts: Vec<usize> = stream
        .windows(AUD.len())
        .enumerate()
        .filter(|(_, window)| *window == AUD)
        // A four-byte start code begins one zero earlier.
        .map(|(at, _)| {
            if at > 0 && stream[at - 1] == 0 {
                at - 1
            } else {
                at
            }
        })
        .collect();
    let mut units = Vec::new();
    for pair in starts.windows(2) {
        units.push(stream[pair[0]..pair[1]].to_vec());
    }
    if let Some(&last) = starts.last() {
        stream.drain(..last);
    }
    units
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The delimiter as ffmpeg writes it, with a four-byte start code.
    const LONG_AUD: [u8; 5] = [0, 0, 0, 1, 9];

    #[test]
    fn pictures_are_cut_at_each_delimiter_and_the_rest_waits() {
        let mut stream = Vec::new();
        stream.extend(LONG_AUD);
        stream.extend([0xf0, 0, 0, 0, 1, 0x67, 1, 2]);
        stream.extend(LONG_AUD);
        stream.extend([0xf0, 0, 0, 0, 1, 0x41, 3]);
        // A three-byte start code works too.
        stream.extend(AUD);
        stream.extend([0xf0, 0, 0]);
        let units = split_access_units(&mut stream);
        assert_eq!(units.len(), 2);
        assert_eq!(&units[0][..5], &LONG_AUD);
        assert_eq!(&units[1][..5], &LONG_AUD);
        assert_eq!(units[1].last(), Some(&3));
        assert_eq!(&stream[..4], &AUD);

        stream.extend([1, 0x41, 4]);
        stream.extend(LONG_AUD);
        assert_eq!(split_access_units(&mut stream).len(), 1);
    }

    #[test]
    fn nothing_comes_out_before_the_second_delimiter() {
        let mut stream = LONG_AUD.to_vec();
        stream.extend([0xf0, 0, 0, 0, 1, 0x65]);
        assert!(split_access_units(&mut stream).is_empty());
        assert_eq!(stream.len(), 11);
    }
}
