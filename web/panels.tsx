import { Activity, ArrowUpRight, Check, CircleHelp, LogIn, MessageSquare, Mic, Send, Sparkles, Square, Trophy, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, errorMessage, type Ball, type Chat, type Match, type Rank, type Session } from "./api.js";
import type { InningsSummary } from "../server/summary.js";

export function BallChip({ ball }: { ball: Ball }) {
  const label = ball.kind === "wicket" ? "Wicket" : ball.kind === "wide" ? "Wide" : ball.kind === "no-ball" ? "No-ball" : `${ball.runs} runs`;
  const symbol = ball.kind === "wicket" ? "W" : ball.kind === "wide" ? "Wd" : ball.kind === "no-ball" ? "Nb" : String(ball.runs);
  const style = ball.kind === "wicket" ? " wicket" : ball.runs >= 4 ? " boundary" : "";
  return <span className={"ball-chip" + style} aria-label={label} title={label}>{symbol}</span>;
}

export function describe(ball: Ball) {
  if (ball.kind === "wicket") return `${ball.batter} is out.`;
  if (ball.kind === "wide") return `Wide ball · ${ball.extras} extras.`;
  if (ball.kind === "no-ball") return `No-ball · ${ball.runs} runs added.`;
  if (ball.runs === 0) return `Dot ball to ${ball.batter}.`;
  return `${ball.batter} adds ${ball.runs} ${ball.runs === 1 ? "run" : "runs"}.`;
}

export function CommentaryPanel({ balls, lines }: { balls: Ball[]; lines: Record<number, string> }) {
  return <section className="panel">
    <div className="panel-title"><Activity size={20} /><h2>Ball-by-ball commentary</h2></div>
    {balls.length === 0 ? <p className="empty">Commentary will appear after the first ball.</p> :
      <ol className="timeline">{[...balls].reverse().map(ball =>
        <li key={ball.seq}>
          <BallChip ball={ball} />
          <div><strong>{lines[ball.seq] ?? describe(ball)}</strong><small>Innings {ball.innings} · Over {ball.over} · Ball #{ball.seq}</small></div>
          <span className="timeline-score">{ball.score.runs}/{ball.score.wickets}</span>
        </li>
      )}</ol>}
  </section>;
}

export function Prediction({ match, session, signIn, live }: { match: Match | null; session: Session | null; signIn: () => void; live: boolean }) {
  const target = match?.predictionTarget;
  const key = target ? `${session?.user.id}:${target.innings}:${target.over}` : "";
  const [pick, setPick] = useState({ key: "", bucket: "" });
  const [saved, setSaved] = useState({ key: "", bucket: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selection = pick.key === key ? pick.bucket : "";
  const submitted = saved.key === key && saved.bucket;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return signIn();
    if (!target || !selection) return;
    setBusy(true);
    setError("");
    try {
      await api("/matches/demo/predictions", { body: { ...target, bucket: selection }, token: session.token });
      setSaved({ key, bucket: selection });
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel prediction">
    <div className="panel-title"><Trophy size={20} /><h2>Predict the over</h2></div>
    {target ? <>
      <p className="panel-copy">How many runs in over {target.over} of innings {target.innings}?</p>
      <form onSubmit={submit}>
        <fieldset disabled={!live || Boolean(submitted) || busy}>
          <legend className="sr-only">Predicted runs</legend>
          <div className="buckets">{["0-5", "6-10", "11+"].map((bucket) =>
            <label className="bucket" key={bucket}>
              <input type="radio" name="bucket" value={bucket} checked={bucket === (submitted || selection)}
                onChange={() => { setError(""); setPick({ key, bucket }); }} />
              <span>{bucket}</span>
            </label>
          )}</div>
        </fieldset>
        {submitted ? <p className="confirmation" role="status"><Check size={16} /> Prediction saved for over {target.over}.</p> :
          <button className="button primary full" disabled={!live || busy || (!selection && Boolean(session))}>
            {busy ? "Saving…" : session ? "Lock in prediction" : "Sign in to predict"} <ArrowUpRight size={16} />
          </button>}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </> : <p className="empty">{match ? "Predictions reopen for the next innings." : "Waiting for the match."}</p>}
  </section>;
}

const questions = ["What is the score?", "Who is the top scorer?", "Who is on strike?", "What happened on the last ball?"];
interface VoiceRecognition {
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>>; resultIndex: number }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
}
const voice = window as Window & {
  SpeechRecognition?: new () => VoiceRecognition;
  webkitSpeechRecognition?: new () => VoiceRecognition;
};
const Recognition = voice.SpeechRecognition ?? voice.webkitSpeechRecognition;

export function Ask() {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const recording = useRef<VoiceRecognition | null>(null);
  useEffect(() => () => {
    const active = recording.current;
    recording.current = null;
    active?.abort();
  }, []);

  async function submit(value: string) {
    if (!value.trim() || busy) return;
    setQuestion(value);
    setBusy(true);
    setAnswer("");
    setError("");
    try {
      const response = await api<{ answer: string }>("/matches/demo/ask", { body: { question: value } });
      setAnswer(response.answer);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  function toggleVoice() {
    if (recording.current) {
      const active = recording.current;
      recording.current = null;
      active.abort();
      setListening(false);
      return;
    }
    if (!Recognition || busy) return;
    const active = new Recognition();
    recording.current = active;
    active.lang = "en-IN";
    const finish = () => {
      if (recording.current !== active) return false;
      recording.current = null;
      setListening(false);
      return true;
    };
    active.onresult = event => {
      if (!finish()) return;
      const text = event.results[event.resultIndex]?.[0]?.transcript;
      if (text) void submit(text.slice(0, 300));
    };
    active.onerror = event => {
      if (finish()) setError(event.error === "not-allowed" ?
        "Allow microphone access or type your question." : "Voice input was unavailable. You can type your question.");
    };
    active.onend = finish;
    setError("");
    try {
      active.start();
      setListening(true);
    } catch {
      finish();
      setError("Voice input could not start. You can type your question.");
    }
  }

  return <section className="panel ask">
    <div className="panel-title"><Sparkles size={20} /><h2>Ask the match</h2></div>
    <p className="panel-copy">Ask about the score, a player’s runs, or the last ball.</p>
    <form className="inline-form" onSubmit={event => { event.preventDefault(); void submit(question); }}>
      <label className="sr-only" htmlFor="question">Match question</label>
      <input id="question" placeholder="Ask a match question…" value={question} onChange={event => setQuestion(event.target.value)} maxLength={300} required />
      {Recognition && <button type="button" className="icon-button" onClick={toggleVoice} aria-pressed={listening}
        aria-label={listening ? "Stop listening" : "Ask with your voice"} disabled={busy}>
        {listening ? <Square size={16} /> : <Mic size={17} />}
      </button>}
      <button className="icon-button" aria-label="Ask question" disabled={busy || listening || !question.trim()}><Send size={17} /></button>
    </form>
    <div className="suggestions" aria-label="Suggested questions">
      {questions.map(value => <button disabled={busy || listening} key={value} onClick={() => void submit(value)}>{value}</button>)}
    </div>
    {listening && <p className="panel-copy" role="status">Listening for your question…</p>}
    {busy && <p className="panel-copy" role="status">Checking the match data…</p>}
    {answer && <p className="answer" role="status">{answer}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

export function ChatPanel({ messages, session, signIn, addChat }: {
  messages: Chat[]; session: Session | null; signIn: () => void; addChat: (message: Chat) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || !text.trim()) return;
    setError("");
    setBusy(true);
    try {
      const result = await api<{ message: Chat }>("/matches/demo/chat", { body: { text }, token: session.token });
      addChat(result.message);
      setText("");
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return <section className="panel">
    <div className="panel-title"><MessageSquare size={20} /><h2>Live chat</h2></div>
    {messages.length === 0 ? <p className="empty">No messages yet. Start the conversation.</p> :
      <ul className="chat-messages" aria-label="Chat messages">{messages.map(message => <li key={message.id}>
        <strong>{message.name}</strong>
        <time dateTime={message.at}>{new Date(message.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
        <p>{message.text}</p>
      </li>)}</ul>}
    {session ? <form className="inline-form" onSubmit={send}>
      <label className="sr-only" htmlFor="chat">Chat message</label>
      <input id="chat" value={text} onChange={event => setText(event.target.value)} maxLength={300} placeholder="Write a message…" required />
      <button className="icon-button" aria-label="Send message" disabled={busy || !text.trim()}><Send size={17} /></button>
    </form> : <button className="button" onClick={signIn}><LogIn size={16} /> Sign in to chat</button>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

export function Leaderboard({ revision }: { revision: number }) {
  const [ranks, setRanks] = useState<Rank[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api<{ leaderboard: Rank[] }>("/matches/demo/leaderboard", { signal: controller.signal })
      .then(result => setRanks(result.leaderboard))
      .catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
    return () => controller.abort();
  }, [revision, retry]);

  return <section className="panel">
    <div className="panel-title"><Trophy size={20} /><h2>Leaderboard</h2></div>
    {error && <p className="error" role="alert">{error} <button className="text-button" onClick={() => setRetry(x => x + 1)}>Retry</button></p>}
    {!error && !ranks && <p className="empty" role="status">Loading rankings…</p>}
    {ranks?.length === 0 && <p className="empty">The leaderboard updates after the first scored prediction.</p>}
    {Boolean(ranks?.length) && <table><thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Points</th></tr></thead>
      <tbody>{ranks?.map(row => <tr key={row.id}><td>{row.rank}</td><td>{row.name}</td><td>{row.points}</td></tr>)}</tbody>
    </table>}
  </section>;
}

export function SummaryPanel({ innings }: { innings: number }) {
  const [result, setResult] = useState<InningsSummary | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!innings) return;
    const controller = new AbortController();
    setError("");
    void api<{ summary: InningsSummary | null }>("/matches/demo/summary", { signal: controller.signal })
      .then(payload => setResult(payload.summary))
      .catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
    return () => controller.abort();
  }, [innings]);
  if (!innings) return null;
  return <section className="panel">
    <div className="panel-title"><Sparkles size={20} /><h2>Innings {innings} highlights</h2></div>
    {error ? <p className="error" role="alert">{error}</p> : result?.innings === innings ?
      <ul className="summary-list">{result.highlights.map(highlight => <li key={highlight}>{highlight}</li>)}</ul> :
      <p className="empty" role="status">Loading highlights…</p>}
  </section>;
}

export function AuthDialog({ dismiss, onSession }: { dismiss: () => void; onSession: (session: Session) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [signup, setSignup] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setError("");
    setBusy(true);
    try {
      onSession(await api<Session>(`/auth/${signup ? "signup" : "login"}`, { body }));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} aria-labelledby="auth-title" onCancel={dismiss}>
    <div className="dialog-heading"><h2 id="auth-title">{signup ? "Join Krikbuzz Live" : "Sign in"}</h2>
      <button className="icon-button" onClick={dismiss} aria-label="Close sign-in"><X size={20} /></button></div>
    <form className="auth-form" onSubmit={submit}>
      {signup && <label>Name<input name="name" required maxLength={60} autoComplete="name" /></label>}
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <label>Password<input name="password" type="password" minLength={8} maxLength={128} required autoComplete={signup ? "new-password" : "current-password"} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary full" disabled={busy}>{busy ? "Please wait…" : signup ? "Create account" : "Sign in"}</button>
    </form>
    <button className="text-button account-toggle" onClick={() => { setSignup(value => !value); setError(""); }}><CircleHelp size={16} />{signup ? "Already have an account? Sign in" : "New here? Create an account"}</button>
  </dialog>;
}
