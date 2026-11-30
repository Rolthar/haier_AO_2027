using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json.Linq;
using Xunit;

namespace Rootech.Rally.Tests
{
    /// <summary>The same cases as the TypeScript rules (rally/test/vectors/rules.json).</summary>
    public class RulesTests
    {
        private static readonly JObject Vectors =
            JObject.Parse(File.ReadAllText(Paths.Repo("rally", "test", "vectors", "rules.json")));

        public static IEnumerable<object[]> StepCases() =>
            Vectors["stepCounter"].Select(c => new object[] { (string)c["name"] });

        public static IEnumerable<object[]> DifficultyCases() =>
            Vectors["difficulty"].Select(c => new object[] { (string)c["name"] });

        private static JToken Case(string group, string name) =>
            Vectors[group].First(c => (string)c["name"] == name);

        [Theory]
        [MemberData(nameof(StepCases))]
        public void StepCounterMatchesTheSharedCases(string name)
        {
            var c = Case("stepCounter", name);
            var o = c["options"];
            var counter = new StepCounter((double)o["lockoutMs"], (double)o["simultaneousMs"], (double)o["minGapMs"],
                (double)o["windowMs"]);
            foreach (var press in c["presses"])
            {
                Assert.True((bool)press[2] == counter.Press((int)press[0], (double)press[1]),
                    $"press {press[0]} at {press[1]}");
            }
            foreach (var rate in c["rates"]) Assert.Equal((double)rate[1], counter.Rate((double)rate[0]), 9);
            Assert.Equal((int)c["steps"], counter.Steps);
        }

        [Theory]
        [MemberData(nameof(DifficultyCases))]
        public void RallyDifficultyMatchesTheSharedCases(string name)
        {
            var c = Case("difficulty", name);
            var s = c["settings"];
            var difficulty = new RallyDifficulty((double)s["startRequiredHz"], (double)s["rampHzPerS"],
                (double)s["staminaMs"], (double)s["rateWindowMs"], (double)s["maxDurationMs"]);
            foreach (var sample in c["samples"])
            {
                var tick = difficulty.Update((double)sample[0], (double)sample[1]);
                Assert.Equal((double)sample[2], tick.Required, 6);
                Assert.Equal((double)sample[3], tick.Stamina, 6);
                var ended = sample[4].Type == JTokenType.Null ? RallyEnd.None
                    : (string)sample[4] == "cap" ? RallyEnd.Cap : RallyEnd.TooSlow;
                Assert.Equal(ended, tick.Ended);
            }
            foreach (var d in c["durations"]) Assert.Equal((long)d[1], difficulty.DurationMs((double)d[0]));
        }

        [Fact]
        public void StepCounterStartsAgainAfterReset()
        {
            var counter = new StepCounter(60, 40, 75, 2000);
            counter.Press(0, 0);
            counter.Reset();
            Assert.Equal(0, counter.Steps);
            Assert.True(counter.Press(0, 10));
        }

        [Fact]
        public void DefaultSettingsMakeItHardPast40Seconds()
        {
            var difficulty = new RallyDifficulty(new RallySettings());
            Assert.Equal(2.5, difficulty.Required(0), 9);
            Assert.Equal(7.5, difficulty.Required(40000), 9);
        }

        [Fact]
        public void RallyRunEndsTooSlowWithTheDurationAsScore()
        {
            var settings = new RallySettings { StaminaMs = 500, RateWindowMs = 2000 };
            var run = new RallyRun("s1", settings);
            // Alternate left and right at 4 steps/s for 3 s, then stop.
            for (int i = 0; i < 12; i++) run.Press(i % 2 == 0 ? 0 : 3, i * 250);
            double t = 0;
            while (!run.Ended && t < 20000)
            {
                t += 16;
                run.Update(t);
            }
            Assert.True(run.Ended);
            Assert.Equal(12, run.Steps);
            var result = run.Result();
            Assert.Equal("s1", result.SessionId);
            Assert.Equal(RallyOutcome.TooSlow, result.Outcome);
            Assert.InRange(result.Score, 2000, 6000);
            Assert.True(run.PeakRate >= 3.5);
        }

        [Fact]
        public void RallyRunStopsAtTheCap()
        {
            var settings = new RallySettings { StartRequiredHz = 0, RampHzPerS = 0, MaxDurationMs = 5000 };
            var run = new RallyRun("s2", settings);
            double t = 0;
            while (!run.Ended) run.Update(t += 16);
            Assert.Equal(RallyOutcome.Cap, run.Result().Outcome);
            Assert.Equal(5000, run.Result().Score);
        }
    }
}
