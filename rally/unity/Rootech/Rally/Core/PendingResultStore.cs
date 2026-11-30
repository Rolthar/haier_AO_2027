// Results saved to a JSON file before they are sent, and kept until the station answers 200
// (saved) or 409 (the docent aborted the session). Unity keeps the file at
// Application.persistentDataPath/pending.json, so a crash or a station restart loses nothing.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace Rootech.Rally
{
    /// <summary>Thread-safe: the game adds results, the poller removes them.</summary>
    public sealed class PendingResultStore
    {
        private readonly string _path;
        private readonly object _gate = new object();
        private readonly List<PendingResult> _items;

        /// <param name="path">The JSON file, or null to keep results in memory only (tests).</param>
        public PendingResultStore(string path)
        {
            _path = path;
            _items = Load(path);
        }

        public int Count
        {
            get { lock (_gate) return _items.Count; }
        }

        /// <summary>Saves a result (replacing any earlier one for the same session).</summary>
        public void Add(PendingResult result)
        {
            if (result == null || string.IsNullOrEmpty(result.SessionId)) throw new ArgumentException("No session id.");
            lock (_gate)
            {
                _items.RemoveAll(r => r.SessionId == result.SessionId);
                _items.Add(result);
                Save();
            }
        }

        /// <summary>The oldest result still to send, or null.</summary>
        public PendingResult Peek()
        {
            lock (_gate) return _items.Count > 0 ? _items[0] : null;
        }

        public bool Contains(string sessionId)
        {
            lock (_gate) return _items.Exists(r => r.SessionId == sessionId);
        }

        public List<PendingResult> All()
        {
            lock (_gate) return new List<PendingResult>(_items);
        }

        public bool Remove(string sessionId)
        {
            lock (_gate)
            {
                if (_items.RemoveAll(r => r.SessionId == sessionId) == 0) return false;
                Save();
                return true;
            }
        }

        private static List<PendingResult> Load(string path)
        {
            if (path == null || !File.Exists(path)) return new List<PendingResult>();
            try
            {
                var items = StationJson.Deserialize<List<PendingResult>>(File.ReadAllText(path, Encoding.UTF8));
                if (items == null) return new List<PendingResult>();
                items.RemoveAll(r => r == null || string.IsNullOrEmpty(r.SessionId));
                return items;
            }
            catch (Exception)
            {
                // Keep the unreadable file for a look later, and start again.
                try { File.Copy(path, path + ".bad", true); } catch (IOException) { }
                return new List<PendingResult>();
            }
        }

        /// <summary>
        /// Writes a temporary file, flushes it to the disk, then swaps it in, so a power cut leaves
        /// either the old file or the new one, never half a file.
        /// </summary>
        private void Save()
        {
            if (_path == null) return;
            string dir = Path.GetDirectoryName(_path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = _path + ".tmp";
            byte[] bytes = new UTF8Encoding(false).GetBytes(StationJson.Serialize(_items));
            using (var stream = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
            }
            if (File.Exists(_path)) File.Replace(tmp, _path, null);
            else File.Move(tmp, _path);
        }
    }
}
