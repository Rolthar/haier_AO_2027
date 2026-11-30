using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json.Linq;
using Xunit;

namespace Rootech.Rally.Tests
{
    /// <summary>The C# types read the shared sample messages (shared/fixtures).</summary>
    public class JsonTests
    {
        private static string Fixture(params string[] parts) =>
            File.ReadAllText(Paths.Repo(new[] { "shared", "fixtures" }.Concat(parts).ToArray()));

        [Fact]
        public void ReadsRallySettingsFromTheSharedFixture()
        {
            var message = StationJson.Deserialize<JObject>(Fixture("station-protocol", "client", "settings.set.json"));
            var settings = StationJson.Deserialize<RallySettings>(message["settings"].ToString());
            Assert.Equal("rally", settings.Station);
            Assert.Equal(3000, settings.CountdownMs);
            Assert.Equal(60, settings.PanelLockoutMs);
            Assert.Equal(75, settings.MinStepGapMs);
            Assert.Equal(2000, settings.RateWindowMs);
            Assert.Equal(2.0, settings.StartRequiredHz);
            Assert.Equal(0.05, settings.RampHzPerS);
            Assert.Equal(1500, settings.StaminaMs);
            Assert.Equal(90000, settings.MaxDurationMs);
        }

        [Fact]
        public void ReadsASessionResponseAndIgnoresUnknownFields()
        {
            const string json = @"{""session"":{""id"":""019ad3c2-7b1e-7c3a-9f2e-3b5d8a1c4e60"",
                ""player"":{""displayName"":""Sam""},""settings"":{""station"":""rally"",""countdownMs"":2000,
                ""newField"":1},""extra"":true},""leaderboard"":[]}";
            var response = StationJson.Deserialize<GameSessionResponse>(json);
            Assert.Equal("Sam", response.Session.Player.DisplayName);
            Assert.Equal(2000, response.Session.Settings.CountdownMs);
            Assert.Equal(75, response.Session.Settings.MinStepGapMs); // missing: the default
            Assert.Empty(response.Leaderboard);
            Assert.Null(StationJson.Deserialize<GameSessionResponse>(@"{""session"":null,""leaderboard"":[]}").Session);
        }

        private static string GameApiFixture(string name) => Fixture("game-api", name + ".json");

        /// <summary>Every file in shared/fixtures/game-api, by its schema (the part before "--").</summary>
        public static IEnumerable<object[]> GameApiFixtures() =>
            Directory.GetFiles(Paths.Repo("shared", "fixtures", "game-api"), "*.json")
                .Select(f => new object[] { Path.GetFileNameWithoutExtension(f) });

        [Theory]
        [MemberData(nameof(GameApiFixtures))]
        public void ReadsEveryGameApiFixture(string name)
        {
            var text = GameApiFixture(name);
            var raw = StationJson.Deserialize<JObject>(text);
            switch (name.Split(new[] { "--" }, System.StringSplitOptions.None)[0])
            {
                case "session-response":
                    var session = StationJson.Deserialize<GameSessionResponse>(text);
                    Assert.Equal(raw["leaderboard"].Count(), session.Leaderboard.Count);
                    if (raw["session"].Type == JTokenType.Null) Assert.Null(session.Session);
                    else
                    {
                        Assert.Equal((string)raw["session"]["id"], session.Session.Id);
                        Assert.Equal((string)raw["session"]["player"]["displayName"], session.Session.Player.DisplayName);
                        Assert.Equal((string)raw["session"]["settings"]["station"], session.Session.Settings.Station);
                        Assert.Equal((int)raw["session"]["settings"]["countdownMs"], session.Session.Settings.CountdownMs);
                    }
                    Assert.Equal((string)raw["leaderboard"][0]["playedAt"], session.Leaderboard[0].PlayedAt);
                    break;
                case "session-query":
                    // Precision's ?button=&plasma= query; Unity sends none, so there is no C# type.
                    Assert.All(raw.Properties(), p => Assert.Contains(p.Name, new[] { "button", "plasma" }));
                    break;
                case "start-response":
                    var start = StationJson.Deserialize<GameStartResponse>(text);
                    Assert.True(start.Ok);
                    Assert.Equal((bool)raw["alreadyStarted"], start.AlreadyStarted);
                    break;
                case "result-request":
                    var request = StationJson.Deserialize<GameResultRequest>(text);
                    Assert.Equal((string)raw["outcome"], request.Outcome);
                    Assert.Equal((double?)raw["score"], request.Score);
                    break;
                case "result-response":
                    var response = StationJson.Deserialize<GameResultResponse>(text);
                    Assert.Equal((int?)raw["rank"], response.Rank);
                    Assert.Equal((string)raw["entryId"], response.EntryId);
                    Assert.Equal(raw["leaderboard"].Count(), response.Leaderboard.Count);
                    break;
                case "error":
                    var error = StationJson.Deserialize<GameError>(text);
                    Assert.Equal((string)raw["reason"], error.Reason);
                    Assert.False(string.IsNullOrEmpty(error.Message));
                    break;
                default:
                    throw new Xunit.Sdk.XunitException("No C# type for fixture " + name);
            }
        }

        [Fact]
        public void TheRallyResultFixtureIsWhatTheGameSends()
        {
            var expected = StationJson.Deserialize<JObject>(GameApiFixture("result-request--rally"));
            var sent = StationJson.Deserialize<JObject>(StationJson.Serialize(
                new GameResultRequest { Score = 38250, Outcome = RallyOutcome.TooSlow }));
            Assert.Equal(expected.Properties().Select(p => p.Name).OrderBy(n => n),
                sent.Properties().Select(p => p.Name).OrderBy(n => n));
            Assert.Equal((string)expected["outcome"], (string)sent["outcome"]);
            Assert.Equal((double)expected["score"], (double)sent["score"]);
        }
    }
}
