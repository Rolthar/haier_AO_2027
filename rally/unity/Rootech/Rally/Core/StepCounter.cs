// Counts steps from dance pad panel presses. Kept in step with rally/src/rules.ts and tested
// against the same cases (rally/test/vectors/rules.json).
using System;
using System.Collections.Generic;

namespace Rootech.Rally
{
    /// <summary>
    /// Counts steps from panel presses (rising edges only: report each press once, never a held
    /// panel). A press counts as a step only if:
    /// 1. it is not within <c>lockoutMs</c> of the last accepted press of the same panel (bounce),
    /// 2. it is on a different panel from the last counted step (one foot tapping does not count),
    /// 3. it is not within <c>simultaneousMs</c> of the last counted step (a jump is one step),
    /// 4. it is at least <c>minGapMs</c> after the last counted step (hand drumming does not count).
    /// The rate is the number of steps in a sliding window, per second.
    /// Not thread-safe: call it from one thread (Unity's main thread).
    /// </summary>
    public sealed class StepCounter
    {
        /// <summary>Two panels pressed within this time count as one step.</summary>
        public const double DefaultSimultaneousMs = 40;

        private readonly double _lockoutMs;
        private readonly double _simultaneousMs;
        private readonly double _minGapMs;
        private readonly double _windowMs;
        private readonly Dictionary<int, double> _lastPress = new Dictionary<int, double>();
        private readonly Queue<double> _times = new Queue<double>();
        private int _lastPanel = -1;
        private double _lastStepAt = double.NegativeInfinity;

        public StepCounter(double lockoutMs, double simultaneousMs, double minGapMs, double windowMs)
        {
            if (windowMs <= 0) throw new ArgumentOutOfRangeException(nameof(windowMs));
            _lockoutMs = lockoutMs;
            _simultaneousMs = simultaneousMs;
            _minGapMs = minGapMs;
            _windowMs = windowMs;
        }

        public StepCounter(RallySettings settings)
            : this(settings.PanelLockoutMs, DefaultSimultaneousMs, settings.MinStepGapMs, settings.RateWindowMs)
        {
        }

        /// <summary>Steps counted since the start (or the last <see cref="Reset"/>).</summary>
        public int Steps { get; private set; }

        /// <summary>Reports a fresh press of <paramref name="panel"/>. Returns true if it counted.</summary>
        public bool Press(int panel, double timeMs)
        {
            double previous;
            if (_lastPress.TryGetValue(panel, out previous) && timeMs - previous < _lockoutMs) return false;
            _lastPress[panel] = timeMs;
            if (panel == _lastPanel) return false;
            if (timeMs - _lastStepAt < Math.Max(_simultaneousMs, _minGapMs)) return false;
            _lastPanel = panel;
            _lastStepAt = timeMs;
            Steps++;
            _times.Enqueue(timeMs);
            return true;
        }

        /// <summary>Steps per second over the window that ends at <paramref name="nowMs"/>.</summary>
        public double Rate(double nowMs)
        {
            double from = nowMs - _windowMs;
            while (_times.Count > 0 && _times.Peek() <= from) _times.Dequeue();
            return _times.Count / (_windowMs / 1000.0);
        }

        public void Reset()
        {
            _lastPress.Clear();
            _times.Clear();
            _lastPanel = -1;
            _lastStepAt = double.NegativeInfinity;
            Steps = 0;
        }
    }
}
