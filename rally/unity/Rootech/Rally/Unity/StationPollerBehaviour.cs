// Unity adapter for StationPoller: one per scene (or on a DontDestroyOnLoad object). It runs the
// poller in the background and raises its events on the main thread, in Update.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace Rootech.Rally.Unity
{
    [DisallowMultipleComponent]
    [DefaultExecutionOrder(-100)]
    public sealed class StationPollerBehaviour : MonoBehaviour
    {
        [Tooltip("The station server on this PC. Use 127.0.0.1, not localhost.")]
        [SerializeField] private string stationUrl = "http://127.0.0.1:8080";

        [Tooltip("Keep this object across scene loads.")]
        [SerializeField] private bool dontDestroyOnLoad = true;

        private StationPoller _poller;

        /// <summary>The station started a session: show "Next up", run the countdown, then the rally.</summary>
        public event Action<GameSession> OnSessionStarted;

        /// <summary>The session was aborted before it started (409). Stay in attract mode.</summary>
        public event Action<string> OnSessionRejected;

        /// <summary>The station saved a result: show the rank and <c>response.Leaderboard</c>.</summary>
        public event Action<PendingResult, GameResultResponse> OnResultSaved;

        /// <summary>Today's top 10, for attract mode. Never null.</summary>
        public IReadOnlyList<LeaderboardEntry> Leaderboard =>
            _poller != null ? _poller.Leaderboard : (IReadOnlyList<LeaderboardEntry>)Array.Empty<LeaderboardEntry>();

        /// <summary>Whether the station answered the last request (for a small status light).</summary>
        public bool StationReachable => _poller != null && _poller.StationReachable;

        /// <summary>
        /// Set true whenever the game is in attract mode and may start a session; the poller clears
        /// it when one starts. It is true at start-up.
        /// </summary>
        public bool Idle
        {
            get => _poller != null && _poller.Idle;
            set { if (_poller != null) _poller.Idle = value; }
        }

        /// <summary>Saves the result to disk and sends it until the station answers.</summary>
        public void SubmitResult(PendingResult result)
        {
            _poller.SubmitResult(result);
        }

        private void Awake()
        {
            // The game must keep running, and polling, if a Windows popup steals focus.
            Application.runInBackground = true;
            if (dontDestroyOnLoad) DontDestroyOnLoad(gameObject);
            var store = new PendingResultStore(Path.Combine(Application.persistentDataPath, "pending.json"));
            _poller = new StationPoller(new Uri(stationUrl), store);
        }

        private void OnEnable()
        {
            _poller.Start();
        }

        private void OnDisable()
        {
            _poller.Stop();
        }

        private void OnDestroy()
        {
            _poller.Dispose();
        }

        private void Update()
        {
            while (_poller.TryDequeueLog(out var line)) Debug.Log("[Station] " + line);
            while (_poller.TryDequeue(out var e))
            {
                try
                {
                    switch (e.Kind)
                    {
                        case StationEventKind.SessionStarted:
                            OnSessionStarted?.Invoke(e.Session);
                            break;
                        case StationEventKind.SessionRejected:
                            OnSessionRejected?.Invoke(e.SessionId);
                            break;
                        case StationEventKind.ResultSaved:
                            OnResultSaved?.Invoke(e.Result, e.Response);
                            break;
                    }
                }
                catch (Exception ex)
                {
                    // A bug in a handler must not stop the next events.
                    Debug.LogException(ex);
                }
            }
        }
    }
}
