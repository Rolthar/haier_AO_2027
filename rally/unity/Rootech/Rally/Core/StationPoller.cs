// The game's link to the station server on the same PC: a small HTTP poller on a background
// task, so it never blocks a frame. Results are sent from the PendingResultStore until the
// station answers. The game reads what happened from a queue on its main thread.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Rootech.Rally
{
    public enum StationEventKind
    {
        /// <summary>
        /// The station accepted <c>start</c>: show "Next up" and run the countdown. It can arrive
        /// while the result or leaderboard screens are up (the docent was quick): cut them short.
        /// </summary>
        SessionStarted,
        /// <summary>The station answered 409 to <c>start</c>: the session was aborted. Stay in attract.</summary>
        SessionRejected,
        /// <summary>
        /// The session being played left the poll, or another replaced it: the docent aborted it.
        /// End the rally, submit nothing and go to attract mode.
        /// </summary>
        SessionAborted,
        /// <summary>The station saved a result. <see cref="StationEvent.Response"/> has the rank and board.</summary>
        ResultSaved,
    }

    public sealed class StationEvent
    {
        public StationEventKind Kind;
        /// <summary>SessionStarted.</summary>
        public GameSession Session;
        /// <summary>
        /// SessionStarted: the station had already started this session (the game restarted
        /// mid-rally). The rally is played again from the start.
        /// </summary>
        public bool AlreadyStarted;
        /// <summary>Every kind.</summary>
        public string SessionId;
        /// <summary>ResultSaved.</summary>
        public PendingResult Result;
        /// <summary>ResultSaved.</summary>
        public GameResultResponse Response;
    }

    public sealed class StationPollerOptions
    {
        /// <summary>How often to ask for the session, in every state.</summary>
        public TimeSpan PollInterval = TimeSpan.FromMilliseconds(500);
        public TimeSpan RequestTimeout = TimeSpan.FromSeconds(2);
        /// <summary>Waits after failed requests, in order; the last one repeats.</summary>
        public TimeSpan[] Backoff =
        {
            TimeSpan.FromSeconds(0.5), TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(5),
        };
    }

    /// <summary>
    /// The protocol:
    /// 1. <c>GET /game/session</c> every 500 ms, always. It tells the station the game is alive, and
    ///    it is how the game learns of a new session or of an abort.
    /// 2. A new session: <c>POST /game/session/{id}/start</c>. 200 raises SessionStarted; 409 raises
    ///    SessionRejected. Each session is started at most once per run of the game.
    /// 3. While a session is being played, the poll must keep returning it; if it is gone or
    ///    replaced, SessionAborted.
    /// 4. <see cref="SubmitResult"/> saves the result, then <c>POST /game/session/{id}/result</c>:
    ///    200 raises ResultSaved. Any 4xx is final and the result is dropped (409: the docent
    ///    aborted; 404 or 400: the station can never take it). Network errors and 5xx are retried.
    /// Failed requests back off 0.5, 1, 2, then 5 s. A saved result is sent before each poll.
    /// </summary>
    public sealed class StationPoller : IDisposable
    {
        private readonly Uri _baseUrl;
        private readonly PendingResultStore _store;
        private readonly StationPollerOptions _options;
        private readonly HttpClient _http;
        private readonly ConcurrentQueue<StationEvent> _events = new ConcurrentQueue<StationEvent>();
        private readonly ConcurrentQueue<string> _logs = new ConcurrentQueue<string>();
        private readonly SemaphoreSlim _wake = new SemaphoreSlim(0);
        private readonly HashSet<string> _handled = new HashSet<string>();
        private CancellationTokenSource _cts;
        private Task _loop;
        private volatile string _playing;
        private volatile bool _reachable;
        private volatile List<LeaderboardEntry> _leaderboard = new List<LeaderboardEntry>();
        private int _failures;

        /// <param name="baseUrl">For example http://127.0.0.1:8080 (use 127.0.0.1, not localhost).</param>
        /// <param name="handler">Tests only: replaces the network.</param>
        public StationPoller(Uri baseUrl, PendingResultStore store, StationPollerOptions options = null,
            HttpMessageHandler handler = null)
        {
            _baseUrl = baseUrl ?? throw new ArgumentNullException(nameof(baseUrl));
            _store = store ?? throw new ArgumentNullException(nameof(store));
            _options = options ?? new StationPollerOptions();
            _http = handler == null ? new HttpClient() : new HttpClient(handler);
            _http.Timeout = _options.RequestTimeout;
            foreach (var pending in _store.All()) _handled.Add(pending.SessionId);
        }

        /// <summary>Whether the station answered the last request.</summary>
        public bool StationReachable => _reachable;

        /// <summary>Today's top 10, from the last poll or result. Never null.</summary>
        public IReadOnlyList<LeaderboardEntry> Leaderboard => _leaderboard;

        /// <summary>The session being played (from SessionStarted until its result or abort), or null.</summary>
        public string PlayingSessionId => _playing;

        public bool IsRunning => _loop != null;

        public void Start()
        {
            if (_loop != null) return;
            _cts = new CancellationTokenSource();
            var token = _cts.Token;
            _loop = Task.Run(() => RunAsync(token));
        }

        public void Stop()
        {
            if (_loop == null) return;
            _cts.Cancel();
            try { _loop.Wait(TimeSpan.FromSeconds(3)); } catch (AggregateException) { }
            _cts.Dispose();
            _cts = null;
            _loop = null;
        }

        public void Dispose()
        {
            Stop();
            _http.Dispose();
            _wake.Dispose();
        }

        /// <summary>Saves a finished rally's result and sends it as soon as possible. Any thread.</summary>
        public void SubmitResult(PendingResult result)
        {
            // No longer playing it: the session leaving the poll from now on is not an abort.
            if (result != null && result.SessionId == _playing) _playing = null;
            _store.Add(result);
            _wake.Release();
        }

        /// <summary>Call from the main thread (Update) until it returns false.</summary>
        public bool TryDequeue(out StationEvent stationEvent)
        {
            return _events.TryDequeue(out stationEvent);
        }

        /// <summary>Log lines from the background task, for the main thread to print.</summary>
        public bool TryDequeueLog(out string line)
        {
            return _logs.TryDequeue(out line);
        }

        // -----------------------------------------------------------------------------------------

        private async Task RunAsync(CancellationToken ct)
        {
            while (!ct.IsCancellationRequested)
            {
                bool ok;
                try
                {
                    var pending = _store.Peek();
                    ok = pending == null || await PostResultAsync(pending, ct).ConfigureAwait(false);
                    ok = await PollSessionAsync(ct).ConfigureAwait(false) && ok;
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception e)
                {
                    Log("poll failed: " + e.Message);
                    ok = false;
                }

                TimeSpan wait;
                if (ok)
                {
                    _failures = 0;
                    wait = _options.PollInterval;
                }
                else
                {
                    var backoff = _options.Backoff;
                    wait = backoff[Math.Min(_failures, backoff.Length - 1)];
                    _failures++;
                }
                try
                {
                    // Wakes early when a result is submitted.
                    await _wake.WaitAsync(wait, ct).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
            }
        }

        /// <summary>Returns false if the station did not answer usefully, so the loop backs off.</summary>
        private async Task<bool> PollSessionAsync(CancellationToken ct)
        {
            var poll = await SendAsync(HttpMethod.Get, "game/session", null, ct).ConfigureAwait(false);
            if (poll == null || poll.Status != HttpStatusCode.OK) return false;
            var body = StationJson.Deserialize<GameSessionResponse>(poll.Body);
            if (body == null) return false;
            if (body.Leaderboard != null) _leaderboard = body.Leaderboard;
            var session = body.Session;

            // The session being played is gone or replaced: the docent aborted it.
            string playing = _playing;
            if (playing != null && (session == null || session.Id != playing))
            {
                _playing = null;
                Log("session " + playing + " was aborted");
                _events.Enqueue(new StationEvent { Kind = StationEventKind.SessionAborted, SessionId = playing });
            }

            // The station keeps returning a session while it is playing; it is started only once.
            if (session == null || string.IsNullOrEmpty(session.Id) || _handled.Contains(session.Id) || _playing != null)
            {
                return true;
            }
            if (session.Settings != null && session.Settings.Station != "rally")
            {
                Log("ignoring a session for the " + session.Settings.Station + " station");
                return true;
            }

            var start = await SendAsync(HttpMethod.Post, "game/session/" + Uri.EscapeDataString(session.Id) + "/start",
                null, ct).ConfigureAwait(false);
            if (start == null) return false;
            if (start.Status == HttpStatusCode.Conflict)
            {
                _handled.Add(session.Id);
                Log("session " + session.Id + " was refused: " + Reason(start.Body));
                _events.Enqueue(new StationEvent { Kind = StationEventKind.SessionRejected, SessionId = session.Id });
                return true;
            }
            if (start.Status != HttpStatusCode.OK) return false;
            var started = Parse<GameStartResponse>(start.Body) ?? new GameStartResponse();
            _handled.Add(session.Id);
            _playing = session.Id;
            if (session.Settings == null) session.Settings = new RallySettings();
            _events.Enqueue(new StationEvent
            {
                Kind = StationEventKind.SessionStarted,
                Session = session,
                SessionId = session.Id,
                AlreadyStarted = started.AlreadyStarted,
            });
            return true;
        }

        /// <summary>Returns false on a network error or a 5xx, so the result is tried again.</summary>
        private async Task<bool> PostResultAsync(PendingResult result, CancellationToken ct)
        {
            var request = new GameResultRequest { Score = result.Score, Outcome = result.Outcome };
            var res = await SendAsync(HttpMethod.Post,
                "game/session/" + Uri.EscapeDataString(result.SessionId) + "/result",
                StationJson.Serialize(request), ct).ConfigureAwait(false);
            if (res == null || (int)res.Status >= 500) return false;
            _store.Remove(result.SessionId);
            if (res.Status != HttpStatusCode.OK)
            {
                // 409 (aborted), 404 (unknown session), 400 (refused): retrying can never help.
                Log("result for " + result.SessionId + " dropped: " + (int)res.Status + " " + Reason(res.Body));
                return true;
            }
            var response = Parse<GameResultResponse>(res.Body) ?? new GameResultResponse();
            if (response.Leaderboard != null) _leaderboard = response.Leaderboard;
            _events.Enqueue(new StationEvent
            {
                Kind = StationEventKind.ResultSaved,
                SessionId = result.SessionId,
                Result = result,
                Response = response,
            });
            return true;
        }

        private sealed class Reply
        {
            public HttpStatusCode Status;
            public string Body;
        }

        /// <summary>Null when the station did not answer (down, refused, timed out).</summary>
        private async Task<Reply> SendAsync(HttpMethod method, string path, string json, CancellationToken ct)
        {
            using (var message = new HttpRequestMessage(method, new Uri(_baseUrl, path)))
            {
                if (json != null) message.Content = new StringContent(json, Encoding.UTF8, "application/json");
                try
                {
                    using (var response = await _http.SendAsync(message, ct).ConfigureAwait(false))
                    {
                        string body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                        _reachable = true;
                        return new Reply { Status = response.StatusCode, Body = body };
                    }
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception e) when (e is HttpRequestException || e is OperationCanceledException)
                {
                    // Refused, reset or timed out (HttpClient reports a timeout as a cancellation).
                    _reachable = false;
                    return null;
                }
            }
        }

        /// <summary>Null when the body is not the JSON expected.</summary>
        private T Parse<T>(string body) where T : class
        {
            try
            {
                return StationJson.Deserialize<T>(body);
            }
            catch (Exception e)
            {
                Log("unexpected response: " + e.Message);
                return null;
            }
        }

        private static string Reason(string body)
        {
            try
            {
                var error = StationJson.Deserialize<GameError>(body);
                if (error != null && error.Reason != null) return error.Reason;
            }
            catch (Exception)
            {
                // Not JSON: fall through.
            }
            return "";
        }

        private void Log(string line)
        {
            _logs.Enqueue(line);
            while (_logs.Count > 200) _logs.TryDequeue(out _);
        }
    }
}
