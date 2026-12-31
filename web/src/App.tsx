import { useEffect, useRef, useState } from 'react';
import { t } from './i18n/en';
import { addSet, ApiError, deleteSet, getSession, logout, syncNow, type LoggedSet, type Session } from './lib/api';
import { cacheSession, cachedSession, readQueue, writeQueue, type Change } from './lib/queue';
import { Log } from './Log';
import { withUpdatedToday } from './lib/log-summary';
import { History, Setup } from './screens';
import './style.css';

const tabs = ['log', 'history', 'setup'] as const;
type Tab = typeof tabs[number];

function TabIcon({ name }: { name: Tab }) {
  const paths: Record<Tab, string> = {
    log: 'M3 12h4l3-7 4 14 3-7h4',
    history: 'M4 19h16M7 15v-3m5 3V8m5 7V5',
    setup: 'M4 6h4m4 0h8M4 12h10m4 0h2M4 18h2m4 0h10M8 4v4m10 2v4m-8 2v4',
  };
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" width="23" height="23">
      <path d={paths[name]} />
    </svg>
  );
}

function MergeDiagram() {
  return (
    <div className="merge-diagram">
      <div className="merge-source">
        <svg aria-hidden="true" viewBox="0 0 90 46" width="90" height="46">
          <path d="M4 12h82M4 23h82M4 34h82" stroke="currentColor" opacity=".24" strokeDasharray="2 4" />
          <g fill="#C8FF3E"><circle cx="9" cy="25" r="3" /><circle cx="23" cy="14" r="3" />
            <circle cx="43" cy="31" r="3" /><circle cx="58" cy="10" r="3" /><circle cx="78" cy="23" r="3" /></g>
        </svg>
        <span>{t('microSets')}</span>
      </div>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 12h15m-6-6 6 6-6 6" />
      </svg>
      <div className="merge-result">
        <strong>{t('dailyWorkout')}</strong>
        <span>
          <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none"
            stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 7V5a3 3 0 0 1 6 0v2M4 7h8a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" />
          </svg>
          {t('privateWorkout')}
        </span>
      </div>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>();
  const [queue, setQueue] = useState<Change[]>([]);
  const [tab, setTab] = useState<Tab>('log');
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [install, setInstall] = useState(false);
  const current = useRef<Session | null>(null);
  const changes = useRef<Change[]>([]);
  const inFlight = useRef(false);
  const followup = useRef(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function setHome(value: Session | null) {
    current.current = value;
    cacheSession(value);
    setSession(value);
  }

  function setChanges(next: Change[], requireStorage = true) {
    const user = current.current?.user.id;
    if (!user) return false;
    if (!writeQueue(user, next) && requireStorage) return false;
    changes.current = next;
    setQueue(next);
    return true;
  }

  function schedule(delay = 1500) {
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { void flush(); }, delay);
  }

  async function flush(force = false) {
    const home = current.current;
    if (!home || home.reauth_required || !navigator.onLine) return;
    if (inFlight.current) {
      followup.current = true;
      return;
    }
    if (!changes.current.length && !force) return;
    inFlight.current = true;
    setWorking(true);
    setSyncFailed(false);
    try {
      const authenticated = await getSession();
      if (authenticated?.user.id !== home.user.id || authenticated.reauth_required) {
        setHome(authenticated);
        changes.current = authenticated ? readQueue(authenticated.user.id) : [];
        setQueue(changes.current);
        if (authenticated && !authenticated.exercises.length) setTab('setup');
        return;
      }
      setHome(authenticated);
      const localDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: authenticated.settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      });
      while (changes.current.length) {
        const change = changes.current[0];
        const recent = change.kind === 'add' && Date.now() - change.set.logged_at < 13 * 86_400_000;
        const result = change.kind === 'add'
          ? await addSet(change.set, recent)
          : await deleteSet(change.id, false);
        if (current.current?.user.id !== home.user.id) return;
        if (result.today) {
          const affectsToday = !change.set || localDay.format(change.set.logged_at) === result.today.local_date;
          setHome(withUpdatedToday(current.current, result.today, affectsToday ? result.sync : undefined));
        }
        setChanges(changes.current.slice(1), false);
      }
      await syncNow();
      const updated = await getSession();
      setHome(updated);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setHome(null);
      } else {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) {
          setMessage(t('queueRejected'));
        }
        setSyncFailed(navigator.onLine && !changes.current.length);
      }
    } finally {
      inFlight.current = false;
      setWorking(false);
      if (followup.current) {
        followup.current = false;
        schedule(0);
      }
    }
  }

  useEffect(() => {
    let mounted = true;
    async function load() {
      let value: Session | null;
      try {
        value = await getSession();
      } catch {
        value = cachedSession();
        if (!value && mounted) setMessage(t('loadFailed'));
      }
      if (!mounted) return;
      setHome(value);
      if (value?.connected && !value.reauth_required) {
        setChanges(readQueue(value.user.id), false);
        if (!value.exercises.length) setTab('setup');
        if (changes.current.length || value.sync.state === 'pending') void flush(true);
      }
    }
    void load();
    function resume() { void flush(true); }
    function visible() { if (document.visibilityState === 'visible') resume(); }
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', visible);
    return () => {
      mounted = false;
      clearTimeout(debounce.current);
      clearTimeout(noticeTimer.current);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);

  function log(exerciseId: string, reps: number) {
    const set = { id: crypto.randomUUID(), exercise_id: exerciseId, reps, logged_at: Date.now() };
    if (!setChanges([...changes.current, { kind: 'add', set }])) {
      setMessage(t('queueFailed'));
      return;
    }
    setMessage('');
    schedule();
  }

  function undo(set: LoggedSet, finalSyncedSet: boolean) {
    const { id } = set;
    if (changes.current.some((item) => item.kind === 'undo' && item.id === id)) return;
    // A failed request can mean the server committed the set before the connection dropped.
    // Replay the same ID and then delete it so either outcome converges.
    const next = [...changes.current, { kind: 'undo', id, set } as const];
    if (!setChanges(next)) {
      setMessage(t('undoFailed'));
      return;
    }
    setNotice(t(finalSyncedSet ? 'lastSyncedSetRemoved' : 'undone'));
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 5000);
    schedule(0);
  }

  async function disconnect() {
    try {
      await logout();
      setHome(null);
      window.location.replace('/');
    } catch {
      setMessage(t('logoutFailed'));
    }
  }

  async function saved(firstRun: boolean) {
    setHome(await getSession());
    if (firstRun) setInstall(true);
  }

  const error = new URLSearchParams(window.location.search).get('error');
  const active = session?.connected && !session.reauth_required;
  return (
    <div className={active ? 'app' : 'app connect-screen'}>
      {active && <header className="brand"><img src="/icons/gtg.svg" alt="" width="32" height="32" />{t('title')}</header>}
      {active && message && <p className="alert" role="alert">{message}</p>}
      {!active && (
        <section className="card connect-card" aria-labelledby="connect-title">
          <img className="connect-mark" src="/icons/gtg.svg" alt="" width="60" height="60" />
          <h1 id="connect-title">{t('title')}</h1>
          <p className="connect-summary">{t('connectSummary')}</p>
          <MergeDiagram />
          <ul className="connect-features">
            <li>{t('connectLogging')}</li>
            <li>{t('connectMerge')}</li>
            <li>{t('connectPrivate')}</li>
          </ul>
          {message && <p className="alert" role="alert">{message}</p>}
          {error && <p className="alert">{t(error === 'denied' ? 'connectionDenied' : 'connectionFailed')}</p>}
          {session === undefined ? <p>{t('checking')}</p> : (
            <>
              <a className="primary" href="/oauth/start">{t(session?.reauth_required ? 'reconnect' : 'connect')}</a>
              <small>{t('connectPermissions')}</small>
            </>
          )}
        </section>
      )}
      {active && (
        <>
          <section className="screen">
            {install ? (
              <section className="card">
                <h1>{t('install')}</h1>
                <p>{t('installIos')}</p>
                <p>{t('installAndroid')}</p>
                <button className="primary" onClick={() => { setInstall(false); setTab('log'); }}>{t('startLogging')}</button>
              </section>
            ) : (
              <>
                {tab === 'log' && <Log home={session} queue={queue} working={working} syncFailed={syncFailed} onLog={log} onUndo={undo} onSync={() => { void flush(true); }} />}
                {tab === 'history' && <History home={session} queue={queue} />}
                {tab === 'setup' && (
                  <Setup home={session} onSave={saved} onSync={() => { void flush(true); }} onLogout={disconnect} />
                )}
              </>
            )}
          </section>
          <nav className="tabs" aria-label={t('navigation')}>
            {tabs.map((name) => (
              <button key={name} aria-current={!install && name === tab ? 'page' : undefined} onClick={() => { setInstall(false); setTab(name); }}>
                <TabIcon name={name} />
                <span>{t(name)}</span>
              </button>
            ))}
          </nav>
        </>
      )}
      {notice && <p role="status" className="snackbar">{notice}</p>}
    </div>
  );
}
