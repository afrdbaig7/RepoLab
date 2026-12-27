import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  BookOpen,
  FlaskConical,
  Bug,
  Link2,
  ChevronRight,
  FileArchive,
  FolderOpen,
  GitBranch,
  Lock,
  Network,
  Play,
  Search,
  Sun,
  Moon,
} from 'lucide-react';
import { request, studio, type Snapshot, type Video } from './api';
import { BlackoutHero } from './BlackoutHero';
import { Terrain } from './Terrain';
import { ToolIcon, Logomark } from './ToolIcon';

import { workflows, type Workflow } from './workflows';

export function Brand() {
  return (
    <a className="studio-brand" href="/">
      <Logomark />
      RepoLab
    </a>
  );
}

export function ThemeButton() {
  const [light, setLight] = useState(() => localStorage.getItem('studio-theme') !== 'dark');
  useEffect(() => {
    document.documentElement.classList.toggle('light', light);
    localStorage.setItem('studio-theme', light ? 'light' : 'dark');
  }, [light]);
  return (
    <button aria-label="Toggle color theme" className="quiet" onClick={() => setLight(!light)}>
      {light ? <Moon size={17} /> : <Sun size={17} />}
    </button>
  );
}

export function Player({ video }: { video: Video }) {
  const [portrait, setPortrait] = useState(location.pathname === '/reels');
  const src = portrait ? video.verticalUrl : video.landscapeUrl;
  return (
    <div className="player">
      {src && (
        <video controls preload="metadata" key={src} src={src}>
          <track kind="captions" srcLang="en" label="English" src={video.captionsUrl} />
        </video>
      )}
      {video.errorMessage && <p role="alert">{video.errorMessage}</p>}
      <div className="row">
        {video.verticalUrl && (
          <button onClick={() => setPortrait(!portrait)}>{portrait ? 'Landscape' : 'Portrait'}</button>
        )}
        {src && (
          <a download="explainer.mp4" href={src}>
            Download MP4
          </a>
        )}
        <a download="captions.vtt" href={video.captionsUrl}>
          WebVTT
        </a>
        <a download="captions.srt" href={video.captionsUrl.replace('captions_vtt', 'captions_srt')}>
          SRT
        </a>
      </div>
      <small>{src ? 'Narration, when present, is AI-generated.' : 'Captions only · No MP4 rendered'}</small>
    </div>
  );
}

function Gallery() {
  const [query, setQuery] = useState('');
  const reels = location.pathname === '/reels';
  const videos = studio?.videos ?? [];
  return (
    <section className="library">
      <div className="row">
        <h2>{studio?.slug || (reels ? 'Reels' : 'Explainer videos')}</h2>
        <a href={reels ? '/videos' : '/reels'}>{reels ? 'All videos' : 'Reels'}</a>
        <input
          type="search"
          placeholder="Search videos"
          aria-label="Search videos"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {!videos.length && (
        <p>
          No public videos yet. <a href={studio?.slug ? '/' + studio.slug : '/'}>Open a repository</a> and
          choose Video to create one.
        </p>
      )}
      <div className={reels ? 'reels' : 'gallery'}>
        {videos.map((video, i) => {
          const title = studio?.titles?.[i] ?? '';
          if ((reels && !video.verticalUrl) || !title.toLowerCase().includes(query.toLowerCase()))
            return null;
          return (
            <article key={video.id}>
              <h3>
                {title}{' '}
                <small>
                  {video.commitId?.slice(0, 7)} · {video.durationSec}s
                </small>
              </h3>
              <Player video={video} />
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Intake({ connected, configured }: { connected: boolean; configured: boolean }) {
  const query = new URLSearchParams(location.search);
  const [kind, setKind] = useState('github');
  const [privateRepo, setPrivateRepo] = useState(query.has('private'));
  const [repo, setRepo] = useState(query.get('repo') || '');
  const [repos, setRepos] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [auth, setAuth] = useState(true);
  const [workflow, setWorkflow] = useState<Workflow>('Trace');
  function choose(target: Workflow) {
    setWorkflow(target);
    const form = document.getElementById('open-repo');
    form?.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
    form
      ?.querySelector<HTMLInputElement>('input:not([type=hidden]):not([type=checkbox])')
      ?.focus({ preventScroll: true });
  }
  const oauth = connected && auth && privateRepo && kind === 'github';

  async function list(page: number) {
    try {
      const data = await request<{ repos: string[] }>('/api/auth/github/repos?page=' + page);
      setRepos((prev) => (page === 1 ? data.repos : [...prev, ...data.repos]));
      setMore(data.repos.length === 100);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  useEffect(() => {
    if (oauth) void list(1);
  }, [oauth]);

  async function analyze(source: string, body: unknown, destination: Workflow = workflow, params = '') {
    setBusy(true);
    setError('');
    try {
      const result = await request<{ viewUrl: string; shareUrl?: string }>('/api/analyze/' + source, body);
      location.assign((result.shareUrl || result.viewUrl) + '#tab=' + destination + params);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void analyze(kind, kind === 'zip' ? form : { ...Object.fromEntries(form), useOAuth: oauth });
  }

  return (
    <div className="launch">
      <div className="entry">
        <div className="entry-copy">
          <h1>
            Explore a repository<span>.</span>
          </h1>
          <p>Map your codebase, test changes, and replay bugs.</p>
          <form id="open-repo" onSubmit={submit}>
            <div className="row sources">
              {(['github', 'zip', 'local'] as const).map((name, i) => {
                const Icon = [GitHubIcon, FileArchive, FolderOpen][i];
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={kind === name}
                    onClick={() => {
                      setKind(name);
                      setError('');
                    }}
                  >
                    <Icon size={15} />
                    {['GitHub', 'ZIP archive', 'Local folder'][i]}
                  </button>
                );
              })}

              {kind === 'github' && (
                <button
                  type="button"
                  className="private"
                  aria-pressed={privateRepo}
                  onClick={() => setPrivateRepo(!privateRepo)}
                >
                  <Lock size={13} /> Private <span className="switch" aria-hidden />
                </button>
              )}
            </div>
            {kind === 'local' && !studio?.allowLocal ? (
              <p>
                Enable local folders on your machine with <code>repolab serve --allow-local</code>.
              </p>
            ) : (
              <fieldset disabled={busy} key={kind}>
                {kind !== 'github' ? (
                  <label className="row">
                    <input name="visibility" type="checkbox" value="public" />
                    Publish this snapshot and its source publicly
                  </label>
                ) : (
                  <input type="hidden" name="visibility" value={privateRepo ? 'private' : 'public'} />
                )}
                <div className="row repo-field">
                  {kind === 'github' && <Link2 size={18} aria-hidden />}
                  {kind === 'github' ? (
                    <input
                      required
                      list="repositories"
                      aria-label="GitHub repository"
                      value={repo}
                      onChange={(e) => setRepo(e.target.value)}
                      name="urlOrSlug"
                      placeholder="owner/repo or GitHub URL"
                    />
                  ) : kind === 'zip' ? (
                    <input type="file" name="file" accept=".zip" required aria-label="ZIP archive" />
                  ) : (
                    <input
                      required
                      name="dirPath"
                      aria-label="Local folder"
                      placeholder="Absolute folder path on this server"
                    />
                  )}
                  {kind !== 'zip' && (
                    <label className="ref-input">
                      <GitBranch size={15} />
                      <input
                        name="ref"
                        aria-label="Branch, tag or commit"
                        placeholder="Branch"
                        defaultValue={query.get('ref') || ''}
                      />
                    </label>
                  )}
                  <button className="primary">
                    {busy ? 'Opening…' : 'Open'} <ArrowRight size={17} />
                  </button>
                </div>
                {privateRepo && kind === 'github' && (
                  <div className="row credentials">
                    {connected && (
                      <label>
                        <input type="checkbox" checked={auth} onChange={(e) => setAuth(e.target.checked)} />{' '}
                        Use GitHub login
                      </label>
                    )}
                    {oauth ? (
                      <>
                        <datalist id="repositories">
                          {repos.map((name) => (
                            <option key={name}>{name}</option>
                          ))}
                        </datalist>
                        <select
                          aria-label="Your GitHub repositories"
                          onChange={(e) => setRepo(e.target.value)}
                          value={repos.includes(repo) ? repo : ''}
                        >
                          <option value="">Choose a repository</option>
                          {repos.map((name) => (
                            <option key={name}>{name}</option>
                          ))}
                        </select>
                        {more && (
                          <button type="button" onClick={() => void list(repos.length / 100 + 1)}>
                            Load more
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <input
                          name="token"
                          type="password"
                          placeholder="GitHub read token (optional)"
                          autoComplete="off"
                          aria-label="GitHub read token"
                        />
                        {configured && !connected && <a href="/api/auth/github/login">Sign in with GitHub</a>}
                      </>
                    )}
                    <small>Only this session can open the snapshot.</small>
                  </div>
                )}
              </fieldset>
            )}
          </form>
          {error && <p role="alert">{error}</p>}
          <div className="under-field">
            <label>
              Open in{' '}
              <span className="pick">
                <select
                  className="destination"
                  aria-label="Open repository in"
                  value={workflow}
                  onChange={(e) => setWorkflow(e.target.value as Workflow)}
                >
                  {workflows.map((group) => (
                    <optgroup key={group.title} label={group.title}>
                      {group.tools.map(([key, title]) => (
                        <option key={key} value={key}>
                          {title}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <ChevronDown size={13} />
              </span>
            </label>
            <div className="examples">
              <span>Examples</span>
              {['pallets/flask', 'expressjs/express', 'fastapi/fastapi'].map((slug) => (
                <a key={slug} href={'/' + slug}>
                  {slug.split('/')[1]}
                </a>
              ))}
            </div>
          </div>
        </div>
        <Terrain />
      </div>
      <div className="directory-head">
        <h2>Workflows</h2>
        <button disabled={busy} onClick={() => void analyze('demo', {}, 'Diagram')}>
          <Play size={14} />
          Try checkout demo
        </button>
      </div>
      <div className="journey-cards">
        {workflows.map((group, i) => {
          const demo = (['Trace', 'Layers', 'Rescue'] as const)[i];
          const Icon = [BookOpen, FlaskConical, Bug][i];
          return (
            <section key={group.title}>
              <div className="group-heading">
                <Icon size={21} strokeWidth={1.75} />
                <h3>{group.title}</h3>
                <button
                  aria-label={'Try ' + demo}
                  title={'Try ' + demo + ' in the demo'}
                  disabled={busy}
                  onClick={() => void analyze('demo', {}, demo)}
                >
                  <ArrowUpRight size={18} />
                </button>
              </div>
              <p>{group.intro}</p>
              <div className="tool-index">
                {group.tools.map(([key, title]) => (
                  <button
                    key={key}
                    title={'Set ' + title + ' as the opening tool'}
                    aria-pressed={workflow === key}
                    onClick={() => choose(key)}
                  >
                    <ToolIcon name={key} />
                    {title}
                    <ArrowRight size={14} />
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <BlackoutHero busy={busy} open={(params) => void analyze('demo', {}, 'Blackout', params)} />
      <div className="row workflow-links">
        <a href="/browse">Browse diagrams</a>
        <a href="/videos">Explainer videos</a>
        <a href="/reels">Portrait reels</a>
        <a href="/mcp">Connect an AI assistant</a>
      </div>
    </div>
  );
}

function GitHubIcon({ size }: { size: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.79-.24.79-.56v-2.16c-3.22.7-3.9-1.37-3.9-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.73.08-.71.08-.71 1.17.08 1.78 1.19 1.78 1.19 1.04 1.77 2.71 1.26 3.38.96.1-.75.4-1.26.74-1.55-2.57-.29-5.28-1.29-5.28-5.73 0-1.27.46-2.3 1.2-3.12-.12-.3-.52-1.48.12-3.08 0 0 .98-.31 3.2 1.2a11.49 11.49 0 0 1 5.81 0c2.22-1.51 3.2-1.2 3.2-1.2.64 1.6.24 2.78.12 3.08.75.82 1.2 1.85 1.2 3.12 0 4.45-2.72 5.43-5.3 5.72.42.36.79 1.07.79 2.15v3.2c0 .31.21.66.8.55A11.6 11.6 0 0 0 12 .7Z" />
    </svg>
  );
}

export function Portal() {
  const page = studio!.page;
  const [items, setItems] = useState<Snapshot[]>([]);
  const [auth, setAuth] = useState({ configured: false, authenticated: false });
  const [search, setSearch] = useState('');
  const [stars, setStars] = useState('0');
  const [sort, setSort] = useState('newest');
  const [offset, setOffset] = useState(0);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    document.title =
      page === 'home' ? 'RepoLab · Simulate failures and plan changes' : 'RepoLab · Repository explorer';
    if (page !== 'home' && page !== 'browse') return;

    request<typeof auth>('/api/auth/github/status')
      .then(setAuth)
      .catch((err) => setError(err.message));
  }, [page]);
  useEffect(() => {
    if (page !== 'home' && page !== 'browse') return;
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        const query = new URLSearchParams({ q: search, stars, sort, offset: String(offset) });
        request<{ snapshots: Snapshot[]; more: boolean }>(
          '/api/snapshots?' + query,
          undefined,
          controller.signal,
        )
          .then((data) => {
            setItems(data.snapshots);
            setMore(data.more);
          })
          .catch((err) => {
            if (!controller.signal.aborted) setError(err.message);
          });
      },
      search ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [page, search, stars, sort, offset]);
  async function clear() {
    if (!confirm('Disconnect GitHub and remove this session’s private snapshots and videos?')) return;
    try {
      await request('/api/credentials/clear', {});
      location.assign('/');
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div className="studio portal">
      <header>
        <Brand />
        <nav className="row" aria-label="Main">
          <a href="/" aria-current={page === 'home' ? 'page' : undefined}>
            Workspace
          </a>
          {['Browse', 'Videos', 'MCP'].map((n) => (
            <a
              key={n}
              aria-current={page === n.toLowerCase() ? 'page' : undefined}
              href={'/' + n.toLowerCase()}
            >
              {n}
            </a>
          ))}
        </nav>
        {(auth.authenticated || items.some((s) => s.visibility === 'private')) && (
          <button onClick={clear}>Clear private session</button>
        )}
        <div className="header-actions">
          <a href="/reels">
            <Play size={13} /> Reels
          </a>
          <ThemeButton />
        </div>
      </header>
      <main>
        {page === 'home' && <Intake configured={auth.configured} connected={auth.authenticated} />}
        {page === 'videos' && <Gallery />}
        {page === 'mcp' && (
          <section className="library">
            <h2>Connect a coding assistant</h2>
            <p>
              Add this read-only HTTP server to your MCP client for published maps, explanations and Mermaid
              diagrams.
            </p>
            <pre>
              {JSON.stringify(
                { mcpServers: { repolab: { type: 'http', url: location.origin + '/mcp' } } },
                null,
                2,
              )}
            </pre>
            <p>
              For a local repository, run <code>repolab mcp --repo .</code> with a stdio client.
            </p>
          </section>
        )}
        {error && <p role="alert">{error}</p>}
        {(page === 'browse' || (page === 'home' && items.length > 0)) && (
          <section className="library">
            <div className="row">
              <h2>{page === 'home' ? 'Recent snapshots' : 'Browse snapshots'}</h2>
              {page === 'home' ? (
                <a href="/browse">View all →</a>
              ) : (
                <>
                  <label className="row">
                    <Search size={15} />
                    <input
                      type="search"
                      value={search}
                      placeholder="Name, language or ref"
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setOffset(0);
                      }}
                    />
                  </label>
                  <select
                    aria-label="Minimum stars"
                    value={stars}
                    onChange={(e) => {
                      setStars(e.target.value);
                      setOffset(0);
                    }}
                  >
                    <option value="0">All stars</option>
                    {[10, 100, 1000, 10000].map((n) => (
                      <option key={n} value={n}>
                        {n}+ stars
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Sort snapshots"
                    value={sort}
                    onChange={(e) => {
                      setSort(e.target.value);
                      setOffset(0);
                    }}
                  >
                    <option value="newest">Newest</option>
                    <option value="stars">Most stars</option>
                    <option value="name">Name</option>
                  </select>
                </>
              )}
            </div>
            {!items.length && (
              <p>
                No matching snapshots. <a href="/">Analyze a repository</a>
              </p>
            )}
            {items.slice(0, page === 'home' ? 4 : undefined).map((s) => (
              <a className="snapshot-row" key={s.id} href={'/api/snapshots/' + s.id + '/view'}>
                {s.visibility === 'private' ? <Lock size={16} /> : <GitBranch size={16} />}
                <strong>{s.owner ? s.owner + '/' + s.repo : s.name}</strong>
                <small>
                  {s.language} {s.stars != null && '★ ' + s.stars.toLocaleString()}
                </small>
                <code>
                  {s.ref_name} · {s.commit_id.replace(/^content:/, '').slice(0, 8)}
                </code>
                <small>{new Date(s.created_at).toLocaleDateString()}</small>
                <ChevronRight size={15} />
              </a>
            ))}
            {page === 'browse' && (
              <div className="row">
                {offset > 0 && <button onClick={() => setOffset(offset - 50)}>Previous page</button>}
                {more && <button onClick={() => setOffset(offset + 50)}>Next page</button>}
              </div>
            )}
          </section>
        )}
      </main>
      <footer>
        <Brand />
        <small>Shortcut · {location.host}/owner/repo</small>
        <a href="/upgrade">Upgrade check</a>
        <a href="/mcp">Connect MCP</a>
      </footer>
    </div>
  );
}
