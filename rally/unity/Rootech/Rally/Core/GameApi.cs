// The station's game API, as Unity sees it. Matches the JSON in @haier/shared (game-api) and the
// station protocol's RallySettings and LeaderboardEntry schemas. Unknown fields are ignored, so
// the station can add optional fields without breaking the game.
//
//   GET  /game/session               -> GameSessionResponse
//   POST /game/session/{id}/start    -> 200, or 409 if the session was aborted
//   POST /game/session/{id}/result   GameResultRequest -> GameResultResponse, or 409 if aborted
using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Serialization;

namespace Rootech.Rally
{
    /// <summary>The Rally settings, tuned live from the ambassador settings page.</summary>
    public sealed class RallySettings
    {
        [JsonProperty("station")] public string Station = "rally";
        [JsonProperty("countdownMs")] public int CountdownMs = 3000;
        [JsonProperty("resultMs")] public int ResultMs = 6000;
        [JsonProperty("leaderboardMs")] public int LeaderboardMs = 10000;
        /// <summary>Ignore a second press of the same panel within this time (bounce).</summary>
        [JsonProperty("panelLockoutMs")] public int PanelLockoutMs = 60;
        /// <summary>The step rate is measured over this sliding window.</summary>
        [JsonProperty("rateWindowMs")] public int RateWindowMs = 2000;
        /// <summary>Required step rate at the start, steps per second.</summary>
        [JsonProperty("startRequiredHz")] public double StartRequiredHz = 2.5;
        /// <summary>How fast the required rate rises, steps per second per second.</summary>
        [JsonProperty("rampHzPerS")] public double RampHzPerS = 0.125;
        /// <summary>How long the player may stay under the required rate before the rally ends.</summary>
        [JsonProperty("staminaMs")] public int StaminaMs = 1500;
        /// <summary>Hard cap on a rally.</summary>
        [JsonProperty("maxDurationMs")] public int MaxDurationMs = 90000;
    }

    public sealed class Player
    {
        [JsonProperty("displayName")] public string DisplayName;
    }

    /// <summary>A session the docent started (or queued) for the game to play.</summary>
    public sealed class GameSession
    {
        [JsonProperty("id")] public string Id;
        [JsonProperty("player")] public Player Player;
        [JsonProperty("settings")] public RallySettings Settings;
    }

    public sealed class LeaderboardEntry
    {
        [JsonProperty("entryId")] public string EntryId;
        [JsonProperty("rank")] public int Rank;
        [JsonProperty("displayName")] public string DisplayName;
        /// <summary>Rally: how long the player lasted, in ms (higher is better).</summary>
        [JsonProperty("score")] public double Score;
        /// <summary>ISO 8601 time, kept as text.</summary>
        [JsonProperty("playedAt")] public string PlayedAt;
    }

    public sealed class GameSessionResponse
    {
        /// <summary>Null when there is nothing to play.</summary>
        [JsonProperty("session")] public GameSession Session;
        /// <summary>Today's top 10, for attract mode.</summary>
        [JsonProperty("leaderboard")] public List<LeaderboardEntry> Leaderboard = new List<LeaderboardEntry>();
    }

    /// <summary>How a rally ended, as the result's <c>outcome</c>.</summary>
    public static class RallyOutcome
    {
        public const string TooSlow = "too_slow";
        public const string Cap = "cap";
    }

    public sealed class GameResultRequest
    {
        /// <summary>Rally: the duration in ms.</summary>
        [JsonProperty("score")] public double Score;
        /// <summary><see cref="RallyOutcome"/>.</summary>
        [JsonProperty("outcome")] public string Outcome;
    }

    public sealed class GameResultResponse
    {
        /// <summary>Rank on today's board, or null.</summary>
        [JsonProperty("rank")] public int? Rank;
        [JsonProperty("entryId")] public string EntryId;
        [JsonProperty("leaderboard")] public List<LeaderboardEntry> Leaderboard = new List<LeaderboardEntry>();
    }

    /// <summary>A result saved on disk until the station answers 200 (saved) or 409 (aborted).</summary>
    public sealed class PendingResult
    {
        [JsonProperty("sessionId")] public string SessionId;
        [JsonProperty("score")] public double Score;
        [JsonProperty("outcome")] public string Outcome;
    }

    /// <summary>The JSON settings for every station message.</summary>
    public static class StationJson
    {
        public static readonly JsonSerializerSettings Settings = new JsonSerializerSettings
        {
            ContractResolver = new DefaultContractResolver(),
            // Keep ISO dates as the strings they are.
            DateParseHandling = DateParseHandling.None,
            MissingMemberHandling = MissingMemberHandling.Ignore,
            NullValueHandling = NullValueHandling.Include,
            Formatting = Formatting.None,
        };

        public static T Deserialize<T>(string json)
        {
            return JsonConvert.DeserializeObject<T>(json, Settings);
        }

        public static string Serialize(object value)
        {
            return JsonConvert.SerializeObject(value, Settings);
        }
    }
}
