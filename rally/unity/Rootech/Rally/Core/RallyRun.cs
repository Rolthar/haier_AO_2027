// One rally: a StepCounter and a RallyDifficulty on one clock. The scene code creates one when
// the countdown ends, feeds it pad presses and calls Update every frame.
using System;

namespace Rootech.Rally
{
    public sealed class RallyRun
    {
        private readonly StepCounter _counter;
        private readonly RallyDifficulty _difficulty;
        private double _elapsedMs;

        public RallyRun(string sessionId, RallySettings settings)
        {
            SessionId = sessionId;
            _counter = new StepCounter(settings);
            _difficulty = new RallyDifficulty(settings);
        }

        public string SessionId { get; }
        public int Steps => _counter.Steps;
        /// <summary>Steps per second at the last <see cref="Update"/>.</summary>
        public double Rate { get; private set; }
        public double PeakRate { get; private set; }
        public RallyTick LastTick { get; private set; }
        public bool Ended => LastTick.Ended != RallyEnd.None;

        /// <summary>A fresh press of a panel, <paramref name="timeMs"/> after the rally went live.</summary>
        public bool Press(int panel, double timeMs)
        {
            if (Ended) return false;
            return _counter.Press(panel, timeMs);
        }

        /// <summary>Call every frame with the time since the rally went live.</summary>
        public RallyTick Update(double elapsedMs)
        {
            if (Ended) return LastTick;
            _elapsedMs = Math.Max(_elapsedMs, elapsedMs);
            Rate = _counter.Rate(_elapsedMs);
            PeakRate = Math.Max(PeakRate, Rate);
            LastTick = _difficulty.Update(_elapsedMs, Rate);
            return LastTick;
        }

        /// <summary>The result to submit once <see cref="Ended"/> is true.</summary>
        public PendingResult Result()
        {
            if (!Ended) throw new InvalidOperationException("The rally has not ended.");
            return new PendingResult
            {
                SessionId = SessionId,
                Score = _difficulty.DurationMs(_elapsedMs),
                Outcome = RallyDifficulty.Outcome(LastTick.Ended),
            };
        }
    }
}
