using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using Xunit;

namespace Rootech.Rally.Tests
{
    /// <summary>A stand-in for the station's three game routes.</summary>
    internal sealed class FakeStation : HttpMessageHandler
    {
        public readonly ConcurrentQueue<string> Requests = new ConcurrentQueue<string>();
        public readonly ConcurrentQueue<string> ResultBodies = new ConcurrentQueue<string>();
        public volatile bool Down;
        /// <summary>The session the poll offers, or null.</summary>
        public volatile string SessionId;
        /// <summary>start and result answer 409.</summary>
        public volatile bool Aborted;
        /// <summary>result answers with this status (for example 404 or 400) instead of 200.</summary>
        public volatile int ResultStatus = 200;
        public int FailResults;
        private readonly ConcurrentDictionary<string, bool> _started = new ConcurrentDictionary<string, bool>();

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            string path = request.RequestUri.AbsolutePath;
            Requests.Enqueue(request.Method + " " + path);
            if (Down) throw new HttpRequestException("Connection refused");
            if (request.Method == HttpMethod.Get && path == "/game/session")
            {
                string id = SessionId;
                string session = id == null ? "null"
                    : @"{""id"":""" + id + @""",""player"":{""displayName"":""Sam""},""settings"":{""station"":""rally"",""countdownMs"":3000}}";
                return Json(HttpStatusCode.OK, @"{""session"":" + session + @",""leaderboard"":[" + Entry("Ana", 41000) + "]}");
            }
            if (request.Method == HttpMethod.Post && path.EndsWith("/start"))
            {
                if (Aborted) return Json(HttpStatusCode.Conflict, @"{""reason"":""aborted"",""message"":""x""}");
                bool again = !_started.TryAdd(path, true);
                return Json(HttpStatusCode.OK, @"{""ok"":true,""alreadyStarted"":" + (again ? "true" : "false") + "}");
            }
            if (request.Method == HttpMethod.Post && path.EndsWith("/result"))
            {
                if (Aborted) return Json(HttpStatusCode.Conflict, @"{""reason"":""aborted"",""message"":""x""}");
                if (Interlocked.Decrement(ref FailResults) >= 0) return Json(HttpStatusCode.InternalServerError, "{}");
                if (ResultStatus != 200)
                {
                    return Json((HttpStatusCode)ResultStatus, @"{""reason"":""unknown_session"",""message"":""x""}");
                }
                ResultBodies.Enqueue(await request.Content.ReadAsStringAsync());
                return Json(HttpStatusCode.OK, @"{""rank"":2,""entryId"":""e1"",""leaderboard"":[" + Entry("Ana", 41000) + "," + Entry("Sam", 38250) + "]}");
            }
            return Json(HttpStatusCode.NotFound, "{}");
        }

        private static string Entry(string name, int score) =>
            @"{""entryId"":""e-" + name + @""",""rank"":1,""displayName"":""" + name + @""",""score"":" + score +
            @",""playedAt"":""2027-01-20T02:01:00.000Z""}";

        private static HttpResponseMessage Json(HttpStatusCode status, string body) =>
            new HttpResponseMessage(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

        public int Count(string suffix) => Requests.Count(r => r.EndsWith(suffix));
    }

    public class StationPollerTests : IDisposable
    {
        private readonly string _dir = Path.Combine(Path.GetTempPath(), "rally-tests-" + Guid.NewGuid());
        private readonly List<StationPoller> _pollers = new List<StationPoller>();

        private static readonly StationPollerOptions Fast = new StationPollerOptions
        {
            PollInterval = TimeSpan.FromMilliseconds(10),
            RequestTimeout = TimeSpan.FromSeconds(1),
            Backoff = new[] { TimeSpan.FromMilliseconds(10), TimeSpan.FromMilliseconds(20) },
        };

        public void Dispose()
        {
            foreach (var p in _pollers) p.Dispose();
            if (Directory.Exists(_dir)) Directory.Delete(_dir, true);
        }

        private StationPoller Poller(FakeStation station, PendingResultStore store = null)
        {
            var poller = new StationPoller(new Uri("http://127.0.0.1:8080"), store ?? new PendingResultStore(null),
                Fast, station);
            _pollers.Add(poller);
            return poller;
        }

        private static StationEvent Next(StationPoller poller, int timeoutMs = 3000)
        {
            var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline)
            {
                if (poller.TryDequeue(out var e)) return e;
                Thread.Sleep(5);
            }
            throw new TimeoutException("no station event");
        }

        private static void Eventually(Func<bool> condition, string what)
        {
            var deadline = DateTime.UtcNow.AddSeconds(3);
            while (DateTime.UtcNow < deadline)
            {
                if (condition()) return;
                Thread.Sleep(5);
            }
            throw new TimeoutException(what);
        }

        [Fact]
        public void StartsASessionOnceAndKeepsPolling()
        {
            var station = new FakeStation { SessionId = "s1" };
            var poller = Poller(station);
            poller.Start();
            var e = Next(poller);
            Assert.Equal(StationEventKind.SessionStarted, e.Kind);
            Assert.False(e.AlreadyStarted);
            Assert.Equal("Sam", e.Session.Player.DisplayName);
            Assert.Equal(3000, e.Session.Settings.CountdownMs);
            Assert.Equal("s1", poller.PlayingSessionId);
            Assert.Equal("Ana", poller.Leaderboard[0].DisplayName);
            Assert.True(poller.StationReachable);

            // It keeps polling during the rally (the station sees the game alive) and never starts
            // the same session twice.
            int polls = station.Count("/game/session");
            Eventually(() => station.Count("/game/session") > polls + 3, "polling during the rally");
            Assert.Equal(1, station.Count("/start"));
            Assert.False(poller.TryDequeue(out _));
        }

        [Fact]
        public void RaisesSessionAbortedWhenThePlayedSessionLeavesThePoll()
        {
            var station = new FakeStation { SessionId = "s1" };
            var poller = Poller(station);
            poller.Start();
            Assert.Equal(StationEventKind.SessionStarted, Next(poller).Kind);
            station.SessionId = null;
            var e = Next(poller);
            Assert.Equal(StationEventKind.SessionAborted, e.Kind);
            Assert.Equal("s1", e.SessionId);
            Assert.Null(poller.PlayingSessionId);
        }

        [Fact]
        public void RaisesSessionAbortedThenStartsTheSessionThatReplacedIt()
        {
            var station = new FakeStation { SessionId = "s1" };
            var poller = Poller(station);
            poller.Start();
            Assert.Equal(StationEventKind.SessionStarted, Next(poller).Kind);
            station.SessionId = "s2";
            Assert.Equal(StationEventKind.SessionAborted, Next(poller).Kind);
            var e = Next(poller);
            Assert.Equal(StationEventKind.SessionStarted, e.Kind);
            Assert.Equal("s2", e.SessionId);
        }

        [Fact]
        public void ASubmittedSessionLeavingThePollIsNotAnAbort()
        {
            var station = new FakeStation { SessionId = "s1" };
            var poller = Poller(station);
            poller.Start();
            Assert.Equal(StationEventKind.SessionStarted, Next(poller).Kind);
            poller.SubmitResult(new PendingResult { SessionId = "s1", Score = 30000, Outcome = RallyOutcome.TooSlow });
            station.SessionId = null;
            Assert.Equal(StationEventKind.ResultSaved, Next(poller).Kind);
            Thread.Sleep(100);
            Assert.False(poller.TryDequeue(out _));
        }

        [Fact]
        public void PlaysTheSameSessionAgainAfterARestart()
        {
            var station = new FakeStation { SessionId = "s1" };
            var first = Poller(station);
            first.Start();
            Assert.False(Next(first).AlreadyStarted);
            first.Dispose();
            var restarted = Poller(station);
            restarted.Start();
            var e = Next(restarted);
            Assert.Equal(StationEventKind.SessionStarted, e.Kind);
            Assert.Equal("s1", e.SessionId);
            Assert.True(e.AlreadyStarted);
        }

        [Fact]
        public void RejectsAnAbortedSession()
        {
            var station = new FakeStation { SessionId = "s1", Aborted = true };
            var poller = Poller(station);
            poller.Start();
            var e = Next(poller);
            Assert.Equal(StationEventKind.SessionRejected, e.Kind);
            Assert.Equal("s1", e.SessionId);
            Assert.Null(poller.PlayingSessionId);
        }

        [Fact]
        public void RetriesAResultOnServerErrorsUntil200()
        {
            var station = new FakeStation { FailResults = 3 };
            var poller = Poller(station);
            poller.Start();
            poller.SubmitResult(new PendingResult { SessionId = "s1", Score = 38250, Outcome = RallyOutcome.TooSlow });
            var e = Next(poller);
            Assert.Equal(StationEventKind.ResultSaved, e.Kind);
            Assert.Equal(2, e.Response.Rank);
            Assert.Equal("Sam", e.Response.Leaderboard[1].DisplayName);
            Assert.Equal(4, station.Count("/result"));
            Assert.Single(station.ResultBodies);
            Assert.True(station.ResultBodies.TryPeek(out var body));
            var json = JObject.Parse(body);
            Assert.Equal(38250, (double)json["score"]);
            Assert.Equal("too_slow", (string)json["outcome"]);
        }

        [Theory]
        [InlineData(409)]
        [InlineData(404)]
        [InlineData(400)]
        public void DropsAResultOnAny4xx(int status)
        {
            var store = new PendingResultStore(null);
            var station = status == 409 ? new FakeStation { Aborted = true } : new FakeStation { ResultStatus = status };
            var poller = Poller(station, store);
            poller.Start();
            poller.SubmitResult(new PendingResult { SessionId = "s1", Score = 1, Outcome = RallyOutcome.Cap });
            Eventually(() => store.Count == 0, "result dropped");
            Thread.Sleep(50);
            Assert.Equal(1, station.Count("/result"));
            Assert.False(poller.TryDequeue(out _));
        }

        [Fact]
        public void AStaleResultDoesNotBlockTheNextSession()
        {
            var file = Path.Combine(_dir, "pending.json");
            new PendingResultStore(file).Add(new PendingResult { SessionId = "old", Score = 1, Outcome = RallyOutcome.Cap });
            var station = new FakeStation { ResultStatus = 404, SessionId = "s2" };
            var poller = Poller(station, new PendingResultStore(file));
            poller.Start();
            var e = Next(poller);
            Assert.Equal(StationEventKind.SessionStarted, e.Kind);
            Assert.Equal("s2", e.SessionId);
            Assert.Equal("[]", File.ReadAllText(file));
        }

        [Fact]
        public void KeepsAResultOnDiskWhileTheStationIsDownAndSendsItAfterARestart()
        {
            var file = Path.Combine(_dir, "pending.json");
            var station = new FakeStation { Down = true };
            var first = Poller(station, new PendingResultStore(file));
            first.Start();
            first.SubmitResult(new PendingResult { SessionId = "s1", Score = 38250, Outcome = RallyOutcome.TooSlow });
            Eventually(() => station.Count("/result") >= 3, "retrying");
            Assert.False(first.StationReachable);
            first.Dispose();
            Assert.Contains("s1", File.ReadAllText(file));

            // Unity restarts and the station is back: the saved result goes first.
            station.Down = false;
            station.SessionId = "s2";
            var restarted = Poller(station, new PendingResultStore(file));
            restarted.Start();
            var saved = Next(restarted);
            Assert.Equal(StationEventKind.ResultSaved, saved.Kind);
            Assert.Equal("s1", saved.SessionId);
            Assert.Equal(StationEventKind.SessionStarted, Next(restarted).Kind);
            Assert.Equal("[]", File.ReadAllText(file));
        }
    }

    public class PendingResultStoreTests : IDisposable
    {
        private readonly string _dir = Path.Combine(Path.GetTempPath(), "rally-store-" + Guid.NewGuid());

        public void Dispose()
        {
            if (Directory.Exists(_dir)) Directory.Delete(_dir, true);
        }

        [Fact]
        public void PersistsAndReloads()
        {
            var file = Path.Combine(_dir, "sub", "pending.json");
            var store = new PendingResultStore(file);
            store.Add(new PendingResult { SessionId = "a", Score = 1, Outcome = "cap" });
            store.Add(new PendingResult { SessionId = "b", Score = 2, Outcome = "too_slow" });
            store.Add(new PendingResult { SessionId = "a", Score = 3, Outcome = "cap" });

            var reloaded = new PendingResultStore(file);
            Assert.Equal(new[] { "b", "a" }, reloaded.All().Select(r => r.SessionId));
            Assert.Equal(3, reloaded.All()[1].Score);
            Assert.True(reloaded.Remove("b"));
            Assert.False(reloaded.Remove("b"));
            Assert.Equal("a", new PendingResultStore(file).Peek().SessionId);
            Assert.False(File.Exists(file + ".tmp"));
        }

        [Fact]
        public void StartsEmptyFromAnUnreadableFileAndKeepsACopy()
        {
            Directory.CreateDirectory(_dir);
            var file = Path.Combine(_dir, "pending.json");
            File.WriteAllText(file, "{ not json");
            var store = new PendingResultStore(file);
            Assert.Equal(0, store.Count);
            Assert.True(File.Exists(file + ".bad"));
        }
    }
}
