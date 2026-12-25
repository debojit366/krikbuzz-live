import { Activity, ArrowRight, ClipboardList, LogIn, LogOut, MessageSquare, Radio, Trophy, Zap } from "lucide-react";
import { useState } from "react";
import { api, errorMessage, readSession, saveSession, type Ball, type Match, type Session } from "./api.js";
import { useMatch } from "./feed.js";
import { WicketAlerts } from "./push.js";
import { Ask, AuthDialog, BallChip, ChatPanel, CommentaryPanel, Leaderboard, Prediction, SummaryPanel, describe } from "./panels.js";

const sections = [
  { name: "Scorecard", icon: ClipboardList },
  { name: "Commentary", icon: Activity },
  { name: "Live chat", icon: MessageSquare },
  { name: "Leaderboard", icon: Trophy },
] as const;

function ScoreHero({ match, connection }: { match: Match | null; connection: string }) {
  const score = match?.score;
  const batting = match?.teams.find(team => team.short === match.batting);
  return <section className="hero" aria-labelledby="match-title">
    <div className="hero-inner">
      <div className="hero-meta"><span className="hero-live"><span className="status-dot" /> {connection.toUpperCase()}</span>
        <span>DEMO MATCH · 10 OVERS</span></div>
      <h1 id="match-title">Mumbai Meteors <span>vs</span> Bengal Blazers</h1>
      <div className="hero-score">
        <div>
          <p className="batting-team">{batting?.name ?? "Match score"}</p>
          <p className="score-number">{score ? <>{score.runs}<span>/{score.wickets}</span></> : "—"}</p>
        </div>
        <dl className="score-metrics">
          <div><dt>Overs</dt><dd>{score?.overs ?? "—"}</dd></div>
          <div><dt>Run rate</dt><dd>{score?.runRate.toFixed(2) ?? "—"}</dd></div>
          <div><dt>Innings</dt><dd>{match?.innings ?? "—"}</dd></div>
        </dl>
      </div>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {score && batting ? `${batting.name}, ${score.runs} runs for ${score.wickets} wickets after ${score.overs} overs. Ball ${match.seq}.` : "Loading the match score"}
      </p>
    </div>
  </section>;
}

function Scorecard({ match, balls, commentary, showCommentary }: {
  match: Match | null; balls: Ball[]; commentary: Record<number, string>; showCommentary: () => void;
}) {
  const last = balls.at(-1);
  const recent = last ? balls.filter(ball => ball.innings === last.innings && ball.over === last.over) : [];
  return <>
    <section className="panel over-panel">
      <div className="spread">
        <div className="panel-title"><Activity size={21} /><h2>{last ? `Over ${last.over}` : "Latest over"}</h2></div>
        {last && <span className="muted small">{last.score.complete ? "Innings complete" : last.overComplete ? "Over complete" : "In progress"}</span>}
      </div>
      {recent.length ? <div className="over-balls">{recent.map(ball => <BallChip ball={ball} key={ball.seq} />)}</div> :
        <p className="empty">{match ? "Waiting for the first delivery." : "Waiting for the match."}</p>}
      {last && <div className="last-ball">
        <strong>{commentary[last.seq] ?? describe(last)}</strong>
        <button className="text-button" onClick={showCommentary}>Full commentary <ArrowRight size={16} /></button>
      </div>}
    </section>
    <section className="panel">
      <div className="panel-title"><ClipboardList size={20} /><h2>Innings scorecard</h2></div>
      {match ? <div className="table-wrap"><table>
        <thead><tr><th scope="col">Batting team</th><th scope="col">Runs</th><th scope="col">Wkts</th><th scope="col">Overs</th><th scope="col">RR</th></tr></thead>
        <tbody><tr>
          <th scope="row">{match.teams.find(team => team.short === match.batting)?.name}</th>
          <td>{match.score.runs}</td><td>{match.score.wickets}</td><td>{match.score.overs}</td><td>{match.score.runRate.toFixed(2)}</td>
        </tr></tbody>
      </table></div> : <p className="empty">Scorecard data will appear here.</p>}
    </section>
    {match && <SummaryPanel innings={match.innings - Number(!match.score.complete)} />}
  </>;
}

export function App() {
  const feed = useMatch();
  const [section, setSection] = useState<typeof sections[number]["name"]>("Scorecard");
  const [dialog, setDialog] = useState(false);
  const [session, setSession] = useState<Session | null>(readSession);
  const [simulating, setSimulating] = useState(false);
  const [adminError, setAdminError] = useState("");
  const settled = feed.balls.findLast(ball => ball.overComplete || ball.score.complete)?.seq ?? 0;
  const signIn = () => setDialog(true);
  function changeSession(next: Session | null) {
    saveSession(next);
    setSession(next);
    setDialog(false);
    setAdminError("");
  }

  async function simulate() {
    if (!session) return;
    setAdminError("");
    setSimulating(true);
    try {
      await api("/matches/demo/simulate", { token: session.token, body: {} });
    } catch (error) {
      setAdminError(errorMessage(error));
    } finally {
      setSimulating(false);
    }
  }

  return <>
    <a href="#main" className="skip-link">Skip to match centre</a>
    <header className="site-header">
      <div className="shell header-inner">
        <a className="brand" href="/" aria-label="Krikbuzz Live home"><span className="brand-icon"><Zap size={22} fill="currentColor" /></span>Krikbuzz<span className="brand-live">Live</span></a>
        <div className="header-actions">
          {session ? <><span className="user-name">{session.user.name}</span><button className="button" onClick={() => changeSession(null)}><LogOut size={16} /> Sign out</button></> :
            <button className="button" onClick={signIn}><LogIn size={16} /> Sign in</button>}
        </div>
      </div>
    </header>
    <main className="shell main" id="main">
      <div className="page-heading"><p className="section-name"><Radio size={18} /> Match centre</p>
        {session?.user.role === "admin" && <button className="button" onClick={() => void simulate()} disabled={simulating}>{simulating ? "Simulating…" : "Simulate ball"}</button>}
      </div>
      {adminError && <p className="error" role="alert">{adminError}</p>}
      <ScoreHero match={feed.match} connection={feed.connection} />
      {feed.connection === "Offline" && feed.match && <p className="panel-copy" role="status">Showing the last saved score. The feed catches up when you reconnect.</p>}
      {feed.error && <p className="match-error" role="alert">{feed.error} <button className="text-button" onClick={feed.retry}>Retry</button></p>}
      <nav className="match-nav" aria-label="Match views">{sections.map(({ name, icon: Icon }) =>
        <button key={name} onClick={() => setSection(name)} aria-pressed={section === name}><Icon size={17} /> {name}</button>
      )}</nav>
      <div className="dashboard">
        <div className="dashboard-main">
          {section === "Scorecard" && <Scorecard match={feed.match} balls={feed.balls} commentary={feed.commentary} showCommentary={() => setSection("Commentary")} />}
          {section === "Commentary" && <CommentaryPanel balls={feed.balls} lines={feed.commentary} />}
          {section === "Live chat" && <ChatPanel messages={feed.messages} session={session} signIn={signIn} addChat={feed.addChat} />}
          {section === "Leaderboard" && <Leaderboard revision={settled} />}
        </div>
        <aside className="dashboard-side" aria-label="Match features">
          <Prediction match={feed.match} session={session} signIn={signIn} live={feed.connection === "Live"} />
          <Ask />
          <WicketAlerts session={session} signIn={signIn} />
        </aside>
      </div>
    </main>
    {dialog && <AuthDialog dismiss={() => setDialog(false)} onSession={changeSession} />}
  </>;
}
