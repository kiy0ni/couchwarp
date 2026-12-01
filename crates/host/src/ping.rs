//! The host's latency limit: a player whose picture arrives too late for a fast game is
//! warned, and becomes a spectator if it does not improve. They stay in the room and can
//! raise their hand again later.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use couchwarp_protocol::signal::GuestId;

/// How long a player may stay above the limit before being warned: a moment of lag
/// (a download, someone else on the Wi-Fi) is no reason to warn anyone.
pub const PATIENCE: Duration = Duration::from_secs(5);
/// How long the warning lasts before the player watches instead.
pub const WARNING: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// Nothing to say.
    Fine,
    /// Over the limit: watching in this many seconds.
    Warn { seconds_left: u8 },
    /// Back under the limit after a warning: the warning goes.
    Cleared,
    /// Over the limit for too long: this player now watches.
    Remove,
}

#[derive(Debug, Default)]
pub struct PingGuard {
    /// When each player went over the limit, and whether they were warned.
    over: HashMap<GuestId, (Instant, bool)>,
}

impl PingGuard {
    /// One latency report of `guest`, a player, against `limit_ms`.
    pub fn report(
        &mut self,
        guest: GuestId,
        latency_ms: u32,
        limit_ms: u32,
        now: Instant,
    ) -> Verdict {
        if latency_ms <= limit_ms {
            return match self.over.remove(&guest) {
                Some((_, true)) => Verdict::Cleared,
                _ => Verdict::Fine,
            };
        }
        let (since, warned) = self.over.entry(guest).or_insert((now, false));
        let over_for = now.saturating_duration_since(*since);
        if over_for < PATIENCE {
            return Verdict::Fine;
        }
        let warned_for = over_for - PATIENCE;
        if warned_for >= WARNING {
            self.over.remove(&guest);
            return Verdict::Remove;
        }
        *warned = true;
        let left = (WARNING - warned_for).as_secs_f64().ceil();
        Verdict::Warn {
            seconds_left: left as u8,
        }
    }

    /// Forgets a guest who left, stopped playing, or when the limit changes.
    pub fn forget(&mut self, guest: GuestId) {
        self.over.remove(&guest);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMIT: u32 = 120;

    #[test]
    fn a_moment_of_lag_says_nothing() {
        let start = Instant::now();
        let mut guard = PingGuard::default();
        assert_eq!(guard.report(1, 300, LIMIT, start), Verdict::Fine);
        assert_eq!(
            guard.report(1, 300, LIMIT, start + Duration::from_secs(4)),
            Verdict::Fine
        );
        assert_eq!(
            guard.report(1, 60, LIMIT, start + Duration::from_secs(5)),
            Verdict::Fine
        );
    }

    #[test]
    fn lasting_lag_warns_then_makes_a_spectator() {
        let start = Instant::now();
        let mut guard = PingGuard::default();
        guard.report(1, 300, LIMIT, start);
        assert_eq!(
            guard.report(1, 300, LIMIT, start + PATIENCE),
            Verdict::Warn { seconds_left: 10 }
        );
        assert_eq!(
            guard.report(
                1,
                300,
                LIMIT,
                start + PATIENCE + Duration::from_millis(3500)
            ),
            Verdict::Warn { seconds_left: 7 }
        );
        assert_eq!(
            guard.report(1, 300, LIMIT, start + PATIENCE + WARNING),
            Verdict::Remove
        );
        // Starting over: the next stretch of lag gets its own patience.
        assert_eq!(
            guard.report(
                1,
                300,
                LIMIT,
                start + PATIENCE + WARNING + Duration::from_secs(1)
            ),
            Verdict::Fine
        );
    }

    #[test]
    fn coming_back_under_the_limit_clears_the_warning() {
        let start = Instant::now();
        let mut guard = PingGuard::default();
        guard.report(1, 300, LIMIT, start);
        guard.report(1, 300, LIMIT, start + PATIENCE);
        assert_eq!(
            guard.report(1, 80, LIMIT, start + PATIENCE + Duration::from_secs(2)),
            Verdict::Cleared
        );
        assert_eq!(
            guard.report(1, 80, LIMIT, start + PATIENCE + Duration::from_secs(3)),
            Verdict::Fine
        );
    }
}
