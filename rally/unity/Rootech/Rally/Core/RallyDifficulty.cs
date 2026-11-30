// The required step rate over time, the stamina meter and the hard cap. Kept in step with
// rally/src/rules.ts and tested against the same cases (rally/test/vectors/rules.json).
using System;

namespace Rootech.Rally
{
    public enum RallyEnd
    {
        /// <summary>Still playing.</summary>
        None,
        /// <summary>Stamina ran out.</summary>
        TooSlow,
        /// <summary>The hard cap (<c>maxDurationMs</c>).</summary>
        Cap,
    }

    public struct RallyTick
    {
        /// <summary>Required step rate now, steps per second.</summary>
        public double Required;
        /// <summary>Stamina left, from 0 (empty) to 1 (full).</summary>
        public double Stamina;
        public RallyEnd Ended;
    }

    /// <summary>
    /// - <c>required(t) = startRequiredHz + rampHzPerS * t</c>.
    /// - For the first <c>rateWindowMs</c> the rate window is still filling, so stamina does not drain.
    /// - After that, stamina drains in real time while the rate is below the required rate, and
    ///   refills at half speed while it is at or above it, so <c>staminaMs</c> is how long a player may
    ///   stay under the required rate. The rally ends when stamina is empty (too slow).
    /// - It always ends at <c>maxDurationMs</c> (cap).
    /// </summary>
    public sealed class RallyDifficulty
    {
        /// <summary>Stamina refills at this fraction of real time while the player keeps up.</summary>
        public const double StaminaRefillRatio = 0.5;

        private readonly double _startRequiredHz;
        private readonly double _rampHzPerS;
        private readonly double _staminaMs;
        private readonly double _rateWindowMs;
        private readonly double _maxDurationMs;
        private double _staminaLeftMs;
        private double _lastElapsedMs;
        private RallyEnd _ended = RallyEnd.None;

        public RallyDifficulty(RallySettings settings)
            : this(settings.StartRequiredHz, settings.RampHzPerS, settings.StaminaMs, settings.RateWindowMs,
                settings.MaxDurationMs)
        {
        }

        public RallyDifficulty(double startRequiredHz, double rampHzPerS, double staminaMs, double rateWindowMs,
            double maxDurationMs)
        {
            _startRequiredHz = startRequiredHz;
            _rampHzPerS = rampHzPerS;
            _staminaMs = staminaMs;
            _rateWindowMs = rateWindowMs;
            _maxDurationMs = maxDurationMs;
            _staminaLeftMs = staminaMs;
        }

        public double Required(double elapsedMs)
        {
            return _startRequiredHz + _rampHzPerS * Math.Max(0, elapsedMs) / 1000.0;
        }

        /// <summary>Advances to <paramref name="elapsedMs"/> (since the rally went live) at this rate.</summary>
        public RallyTick Update(double elapsedMs, double rate)
        {
            double required = Required(elapsedMs);
            if (_ended == RallyEnd.None)
            {
                double dt = Math.Max(0, elapsedMs - _lastElapsedMs);
                _lastElapsedMs = Math.Max(_lastElapsedMs, elapsedMs);
                if (elapsedMs >= _rateWindowMs)
                {
                    if (rate < required) _staminaLeftMs -= dt;
                    else _staminaLeftMs = Math.Min(_staminaMs, _staminaLeftMs + dt * StaminaRefillRatio);
                }
                if (elapsedMs >= _maxDurationMs) _ended = RallyEnd.Cap;
                else if (_staminaLeftMs <= 0) _ended = RallyEnd.TooSlow;
            }
            return new RallyTick
            {
                Required = required,
                Stamina = _staminaMs > 0 ? Math.Max(0, _staminaLeftMs) / _staminaMs : 0,
                Ended = _ended,
            };
        }

        /// <summary>The rally's duration (the score), capped at <c>maxDurationMs</c>.</summary>
        public long DurationMs(double elapsedMs)
        {
            // Math.Round would round half to even; the TypeScript copy rounds half up.
            return (long)Math.Min(Math.Floor(elapsedMs + 0.5), _maxDurationMs);
        }

        /// <summary>The result's <c>outcome</c> for how the rally ended.</summary>
        public static string Outcome(RallyEnd ended)
        {
            return ended == RallyEnd.Cap ? RallyOutcome.Cap : RallyOutcome.TooSlow;
        }
    }
}
