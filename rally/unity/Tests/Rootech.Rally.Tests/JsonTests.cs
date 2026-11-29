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
            var message = StationJson.Deserialize<JObject>(Fixture("station-protocol", "server", "settings.update.json"));
            var settings = StationJson.Deserialize<RallySettings>(message["settings"].ToString());
            Assert.Equal("rally", settings.Station);
            Assert.Equal(3000, settings.CountdownMs);
            Assert.Equal(60, settings.PanelLockoutMs);
            Assert.Equal(2000, settings.RateWindowMs);
            Assert.Equal(2.0, settings.StartRequiredHz);
            Assert.Equal(0.05, settings.RampHzPerS);
            Assert.Equal(1500, settings.StaminaMs);
            Assert.Equal(90000, settings.MaxDurationMs);
        }

        [Fact]
        public void ReadsLeaderboardEntriesAndKeepsDatesAsText()
        {
            var message = StationJson.Deserialize<JObject>(Fixture("station-protocol", "server", "leaderboard.update.json"));
            var entries = StationJson.Deserialize<List<LeaderboardEntry>>(message["entries"].ToString());
            Assert.NotEmpty(entries);
            Assert.Equal(1, entries[0].Rank);
            Assert.Equal("Sam", entries[0].DisplayName);
            Assert.Equal(38250, entries[0].Score);
            Assert.Equal("2027-01-20T02:01:00.000Z", entries[0].PlayedAt);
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
            Assert.Empty(response.Leaderboard);
            Assert.Null(StationJson.Deserialize<GameSessionResponse>(@"{""session"":null,""leaderboard"":[]}").Session);
        }

        [Fact]
        public void WritesTheResultBodyTheStationExpects()
        {
            var json = JObject.Parse(StationJson.Serialize(new GameResultRequest { Score = 38250, Outcome = RallyOutcome.Cap }));
            Assert.Equal(38250, (double)json["score"]);
            Assert.Equal("cap", (string)json["outcome"]);
            Assert.Equal(2, json.Count);
        }

        /// <summary>
        /// The game API fixtures (shared/fixtures/game-api) arrive with the station server branch.
        /// Until then there is nothing to read and this passes trivially.
        /// </summary>
        [Fact]
        public void ReadsEveryGameApiFixture()
        {
            var dir = Paths.Repo("shared", "fixtures", "game-api");
            if (!Directory.Exists(dir)) return;
            foreach (var file in Directory.GetFiles(dir, "*.json"))
            {
                var text = File.ReadAllText(file);
                var obj = JObject.Parse(text);
                if (obj.ContainsKey("session"))
                {
                    var r = StationJson.Deserialize<GameSessionResponse>(text);
                    Assert.NotNull(r.Leaderboard);
                    if (r.Session != null) Assert.False(string.IsNullOrEmpty(r.Session.Id), file);
                }
                else if (obj.ContainsKey("rank"))
                {
                    Assert.NotNull(StationJson.Deserialize<GameResultResponse>(text).Leaderboard);
                }
                else if (obj.ContainsKey("score") && obj.ContainsKey("outcome"))
                {
                    Assert.False(string.IsNullOrEmpty(StationJson.Deserialize<GameResultRequest>(text).Outcome), file);
                }
            }
        }
    }
}
