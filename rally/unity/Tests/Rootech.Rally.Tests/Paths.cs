using System;
using System.IO;

namespace Rootech.Rally.Tests
{
    /// <summary>Finds files in the monorepo from the test's build folder.</summary>
    internal static class Paths
    {
        public static string RepoRoot
        {
            get
            {
                var dir = new DirectoryInfo(AppContext.BaseDirectory);
                while (dir != null && !File.Exists(Path.Combine(dir.FullName, "pnpm-workspace.yaml"))) dir = dir.Parent;
                if (dir == null) throw new InvalidOperationException("Run the tests inside the monorepo.");
                return dir.FullName;
            }
        }

        public static string Repo(params string[] parts)
        {
            var all = new string[parts.Length + 1];
            all[0] = RepoRoot;
            Array.Copy(parts, 0, all, 1, parts.Length);
            return Path.Combine(all);
        }
    }
}
