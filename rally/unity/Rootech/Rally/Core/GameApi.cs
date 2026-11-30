// The station's game API, as Unity sees it. Matches shared/src/game-api.ts and its JSON Schema
// (shared/json-schema/game-api) and fixtures (shared/fixtures/game-api). Unknown fields are
// ignored, so the station can add optional fields without breaking the game.
//
//   GET  /game/session               -> GameSessionResponse (a session only after the docent presses
//                                       Play, and for as long as it is playing). Unity sends no
//                                       query (the ?button=&plasma= query is Precision's).
//   POST /game/session/{id}/start    -> 200 GameStartResponse, also on a repeat; 409 GameError if aborted
//   POST /game/session/{id}/result   GameResultRequest -> GameResultResponse; 409 GameError if aborted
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
        /// <summary>First day of the event (yyyy-mm-dd), or null. Not used by the game.</summary>
        [JsonProperty("eventStartDate")] public string EventStartDate;
        /// <summary>Ignore a second press of the same panel within this time (bounce).</summary>
        [JsonProperty("panelLockoutMs")] public int PanelLockoutMs = 60;
        /// <summary>Steps closer together than this do not count (hand drumming). 75 if missing.</summary>
        [JsonProperty("minStepGapMs")] public int MinStepGapMs = 75;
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

    /// <summary>A session the docent started for the game to play.</summary>
    public sealed class GameSession
    {
        [JsonProperty("id")] public string Id;
        [JsonProperty("player")] public Player Player;
        /// <summary>The settings this session is played under (Station is "rally" for Rally).</summary>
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

    /// <summary>
    /// How a rally ended, as the result's <c>outcome</c>. Both carry a score. (The station's full
    /// list is scored, too_slow, cap, too_early, missed and fault; Rally sends only these two.)
    /// </summary>
    public static class RallyOutcome
    {
        public const string TooSlow = "too_slow";
        public const string Cap = "cap";
    }

    public sealed class GameStartResponse
    {
        [JsonProperty("ok")] public bool Ok;
        /// <summary>True when the session was already playing (a repeat, or the game restarted).</summary>
        [JsonProperty("alreadyStarted")] public bool AlreadyStarted;
    }

    public sealed class GameResultRequest
    {
        /// <summary>Rally: the duration in ms. Null only for outcomes without a score (Precision).</summary>
        [JsonProperty("score")] public double? Score;
        /// <summary><see cref="RallyOutcome"/>.</summary>
        [JsonProperty("outcome")] public string Outcome;
    }

    /// <summary>Any refusal: 409 "aborted" or "replaced", 404, 400, 403.</summary>
    public sealed class GameError
    {
        [JsonProperty("reason")] public string Reason;
        [JsonProperty("message")] public string Message;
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
