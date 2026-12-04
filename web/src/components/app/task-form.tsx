import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent, FormEvent, ReactNode, Ref } from 'react'
import { stage } from '@/lib/attach'
import { cleanName, formatSize } from '@/lib/files'
import { agentPlaceholder, pingPlaceholder } from '@/lib/people'
import { URGENCIES, urgencyOf } from '@/lib/tasks'
import type { Urgency } from '@/lib/tasks'
import { DAY_MS, MAX_DAYS, dateTime, dayKey, laterDefault, timeKey } from '@/lib/time'
import { charsLeft, checkLater } from '@/lib/validate'
import { Icon } from './icon'
import { TimeField } from './time-field'
import { NO_APP, PeoplePicker } from './people-picker'
import type { Person } from './people-picker'
import { useNudge } from './sign-in'

export const MAX_TITLE = 200

/** `to` is the recipient's userId; `forAgent` sends it to their agent instead. */
export type NewTask = { title: string; urgency: Urgency; dueAt: number; to: string; forAgent: boolean; files?: File[] }
export type SendResult = { ok: true } | { ok: false; error: string }

const NOTES: Record<string, string> = {
  'no-time': 'Pick a day and time.',
  'past-time': 'That time has passed.',
  'bad-time': "That time doesn't work.",
  'no-device': `${NO_APP}.`,
  'rate-limited': 'Too many pings. Try again in a moment.',
  count: 'Up to 10 files in one ping.',
  size: 'Files can be 10 MB together.',
  folder: "Folders can't be sent. Zip it first.",
  'files-read': "Couldn't read a file. Attach it again.",
  'files-too-large': 'Files can be 10 MB together.',
  'files-quota': "That's 50 MB of files today. Try again tomorrow.",
  'files-auth': 'Sign in again to send files.',
  'files-upload': "The files didn't upload. Try again.",
  'no-file': "The files didn't upload. Try again.",
}
const FAILED = "Didn't send. Try again."
export const NO_APP_FOR = (name: string) => `${name.split(' ')[0]} hasn't set up the Mac app yet, so pings can't reach them.`
/** Their Mac app is older than files: the key would have nowhere to go. */
export const NO_FILES_FOR = (name: string, self?: boolean) =>
  self ? 'Your Mac app is too old for files. Update pingme first.' : `${name.split(' ')[0]}'s Mac app is too old for files.`
const ATTACH = 'Attach files'
const EMPTY = 'Write what you need.'
const AGENT = 'Agent'
const LATER = 'Send later'

/** Who the form sends to when nobody was picked: the first contact that has the app. */
/** A contact with the app first, so adding yourself to the list never changes where pings go. */
function defaultPerson(people: Person[]) {
  return people.find((p) => p.hasMac && !p.self) ?? people.find((p) => p.self) ?? people[0] ?? null
}

export function TaskForm({
  on,
  people,
  onSend,
  panelRef,
  aside,
}: {
  on: boolean
  /** The member's contacts; null while they load. */
  people: Person[] | null
  onSend: (task: NewTask) => Promise<SendResult>
  panelRef: Ref<HTMLFormElement>
  /** Sits at the right end of the row of small controls (the sent-list toggle). */
  aside?: ReactNode
}) {
  const titleRef = useRef<HTMLInputElement>(null)
  const [title, setTitle] = useState('')
  // Both kept after sending: several messages for the same person or agent in a row are common.
  const [picked, setPicked] = useState<string | null>(null)
  const [forAgent, setForAgent] = useState(false)
  const list = people ?? []
  const chosen = list.find((p) => p.userId === picked) ?? defaultPerson(list)
  // Without the app nothing can reach them. While contacts load, sending just waits for them.
  const blocked = people !== null && !chosen?.hasMac
  const [urgency, setUrgency] = useState<Urgency>('green')
  const [later, setLater] = useState(false)
  const [day, setDay] = useState('')
  const [time, setTime] = useState('')
  const [note, setNote] = useState<string | null>(null)
  // Counts sends, only to replay the send animation.
  const [flown, setFlown] = useState(0)
  // Send with nothing written: the line shakes and stays marked until the next keystroke. No text on screen.
  const [empty, setEmpty] = useState(false)
  const { cls: nudgeCls, nudge } = useNudge()
  const { cls: laterNudgeCls, nudge: nudgeLater } = useNudge()
  // Attached files: sealed on this device when the ping goes, never uploaded before.
  const [files, setFiles] = useState<File[]>([])
  const filesRef = useRef<File[]>([])
  filesRef.current = files
  const pickRef = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)

  function attach(incoming: File[], folder = false) {
    if (incoming.length === 0) {
      if (folder) setNote(NOTES.folder)
      return
    }
    const r = stage(filesRef.current, incoming)
    filesRef.current = r.files
    setFiles(r.files)
    setNote(r.error ? NOTES[r.error] : folder ? NOTES.folder : null)
  }
  const attachRef = useRef(attach)
  attachRef.current = attach

  // Files dropped anywhere on the page attach, while the form is the one on screen.
  useEffect(() => {
    if (!on) return
    let depth = 0
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth += 1
      setDrag(true)
    }
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDrag(false)
    }
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      setDrag(false)
      const items = Array.from(e.dataTransfer?.items ?? [])
      const folder = items.some((i) => i.webkitGetAsEntry?.()?.isDirectory)
      const picked = items
        .filter((i) => i.kind === 'file' && !i.webkitGetAsEntry?.()?.isDirectory)
        .map((i) => i.getAsFile())
        .filter((f): f is File => f !== null)
      attachRef.current(items.length ? picked : Array.from(e.dataTransfer?.files ?? []), folder)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
      setDrag(false)
    }
  }, [on])

  function paste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = Array.from(e.clipboardData?.files ?? [])
    if (pasted.length === 0) return
    e.preventDefault()
    attach(pasted)
  }

  function unattach(f: File) {
    const next = filesRef.current.filter((x) => x !== f)
    filesRef.current = next
    setFiles(next)
    setNote(null)
    titleRef.current?.focus()
  }

  function toggleLater() {
    const picked = dateTime(day, time)
    if (!later && (picked === null || picked < Date.now())) {
      const at = laterDefault(Date.now())
      setDay(dayKey(at))
      setTime(timeKey(at))
    }
    setLater(!later)
    setNote(null)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const text = title.trim()
    if (!text) {
      setEmpty(true)
      nudge()
      titleRef.current?.focus()
      return
    }
    if (blocked || !chosen) {
      nudge()
      if (chosen) setNote(chosen.self ? NOTES['no-device'] : NO_APP_FOR(chosen.name))
      return
    }
    if (files.length && !chosen.files) {
      nudge()
      setNote(NO_FILES_FOR(chosen.name, chosen.self))
      return
    }
    const now = Date.now()
    let dueAt = now
    // The agent gets it now, once.
    if (later && !forAgent) {
      const when = checkLater(day, time, now)
      if (!when.ok) {
        nudgeLater()
        return setNote(NOTES[when.error])
      }
      dueAt = when.at
    }
    const task: NewTask = { title: text, urgency, dueAt, to: chosen.userId, forAgent, ...(files.length ? { files } : {}) }
    const before = { title, urgency, later, day, time, files }

    // The row is in the sent list right away, the form is ready for the next one.
    setNote(null)
    setFlown((n) => n + 1)
    setTitle('')
    setUrgency('green')
    setLater(false)
    filesRef.current = []
    setFiles([])
    titleRef.current?.focus()

    const res = await onSend(task)
    if (res.ok) return
    setNote(res.error === 'no-file-device' ? NO_FILES_FOR(chosen.name, chosen.self) : (NOTES[res.error] ?? FAILED))
    // Put it back, unless a new task is already being typed.
    if (titleRef.current && titleRef.current.value === '') {
      setTitle(before.title)
      setUrgency(before.urgency)
      setLater(before.later)
      setDay(before.day)
      setTime(before.time)
      if (filesRef.current.length === 0) {
        filesRef.current = before.files
        setFiles(before.files)
      }
    }
  }

  // Only read the clock once the panel is open, so the server render matches the first client render.
  const today = later ? Date.now() : 0
  const laterOn = later && !forAgent
  // The same check as on send, shown as soon as the picked time is off.
  const when = laterOn ? checkLater(day, time, Date.now()) : null
  const laterBad = when && !when.ok ? NOTES[when.error] : null
  // A contact without the app is said right away, not after a send that cannot work.
  const noApp = blocked && chosen && !chosen.self ? NO_APP_FOR(chosen.name) : null
  // Files for someone whose Mac cannot take them: said as soon as both are true.
  const noFiles = files.length && chosen && chosen.hasMac && !chosen.files ? NO_FILES_FOR(chosen.name, chosen.self) : null
  const shownNote = note ?? laterBad ?? noApp ?? noFiles
  const left = charsLeft(title.length, MAX_TITLE)
  const cls = ['ps', 'pf', urgencyOf(urgency).cls, on ? 'on' : '', title.trim() ? 'has' : '', drag ? 'drag' : '', empty || (note && !laterBad) ? 'bad' : '']
    .filter(Boolean)
    .join(' ')
  const total = files.reduce((n, f) => n + f.size, 0)

  return (
    <form ref={panelRef} className={cls} inert={!on} aria-hidden={!on || undefined} aria-label="New ping" onSubmit={submit} noValidate>
      <p className={left === null ? 'ps-note' : 'ps-note short'} id="u-form-note" role="status" aria-live="polite">
        {shownNote}
        {empty && !shownNote && <span className="vh">{EMPTY}</span>}
      </p>
      <span className={['ps-count', left === null ? '' : 'on', left === 0 ? 'full' : ''].filter(Boolean).join(' ')} id="u-count" aria-hidden={left === null || undefined}>
        <span aria-hidden="true">{left ?? 0}</span>
        <span className="vh">{left === null ? '' : `${left} characters left`}</span>
      </span>
      {/* Above the input, in the empty top of the screen: attaching moves nothing. */}
      <ul className={files.length ? 'pf-files on' : 'pf-files'} aria-label={files.length ? `Attached: ${files.length} ${files.length === 1 ? 'file' : 'files'}, ${formatSize(total)}` : undefined}>
        {files.map((f) => {
          const name = cleanName(f.name)
          return (
            <li key={`${f.name}|${f.size}|${f.lastModified}`} className="fchip">
              <Icon name="file" size={15} />
              <span className="fchip-n" title={name}>
                {name}
              </span>
              <span className="fchip-s">{formatSize(f.size)}</span>
              <button type="button" className="fchip-x" aria-label={`Remove ${name}`} title="Remove" onClick={() => unattach(f)}>
                <Icon name="x" size={14} />
              </button>
            </li>
          )
        })}
      </ul>
      <label className="vh" htmlFor="u-title">{forAgent ? 'Message for the agent' : 'Ping'}</label>
      <div className={`line ${nudgeCls}`.trim()}>
        <input
          ref={titleRef}
          className="pf-in"
          id="u-title"
          name="title"
          type="text"
          placeholder={drag ? 'Drop files to attach' : forAgent ? agentPlaceholder(chosen?.name, chosen?.self) : pingPlaceholder(chosen?.name, chosen?.self)}
          onPaste={paste}
          autoComplete="off"
          enterKeyHint="send"
          maxLength={MAX_TITLE}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value)
            if (note) setNote(null)
            if (empty) setEmpty(false)
          }}
          aria-invalid={empty || undefined}
          aria-describedby={left === null ? 'u-form-note' : 'u-form-note u-count'}
        />
        <button type="submit" className="go" aria-label="Send" title={blocked && chosen ? NO_APP : 'Send'} aria-disabled={blocked || undefined}>
          <span key={flown} className={flown ? 'go-i fly' : 'go-i'}>
            <Icon name="send" size={20} />
          </span>
        </button>
        <span key={`sweep-${flown}`} className={flown ? 'sweep run' : 'sweep'} aria-hidden="true" />
      </div>
      <div className="tools">
        {list.length >= 2 && chosen ? (
          <>
            <PeoplePicker
              people={list}
              chosen={chosen}
              onPick={(id) => {
                setPicked(id)
                setNote(null)
              }}
            />
            <button
              type="button"
              className="tool ag"
              aria-pressed={forAgent}
              aria-label={AGENT}
              title={AGENT}
              onClick={() => {
                if (!forAgent) setLater(false)
                setForAgent(!forAgent)
                setNote(null)
              }}
            >
              <Icon name="robot" />
            </button>
          </>
        ) : (
          <fieldset className="tos" data-to={forAgent ? 'agent' : 'person'}>
            <legend className="vh">To</legend>
            <label title={!chosen ? undefined : chosen.hasMac ? chosen.name : NO_APP} className={chosen && !chosen.hasMac ? 'nomac' : undefined}>
              <input
                type="radio"
                name="to"
                value="person"
                aria-label={chosen ? (chosen.hasMac ? chosen.name : `${chosen.name}, ${NO_APP.toLowerCase()}`) : 'Person'}
                checked={!forAgent}
                onChange={() => {
                  setForAgent(false)
                  setNote(null)
                }}
              />
              <span>
                <Icon name="user" />
                {chosen?.hasMac && chosen.online && <i className="on-dot" />}
              </span>
            </label>
            <label title={AGENT}>
              <input
                type="radio"
                name="to"
                value="agent"
                aria-label={AGENT}
                checked={forAgent}
                onChange={() => {
                  setForAgent(true)
                  setLater(false)
                  setNote(null)
                }}
              />
              <span>
                <Icon name="robot" />
              </span>
            </label>
          </fieldset>
        )}
        <fieldset className="urgs">
          <legend className="vh">How urgent</legend>
          {URGENCIES.map((u) => (
            <label key={u.value} className={u.cls} title={u.word}>
              <input type="radio" name="urgency" value={u.value} aria-label={u.word} checked={urgency === u.value} onChange={() => setUrgency(u.value)} />
              <span />
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          className={forAgent ? 'tool off' : 'tool'}
          aria-expanded={later}
          aria-controls="u-later"
          aria-label={LATER}
          title={LATER}
          onClick={toggleLater}
          inert={forAgent}
          aria-hidden={forAgent || undefined}
        >
          <Icon name="clock" />
        </button>
        <button
          type="button"
          className={files.length ? 'tool has-files' : 'tool'}
          aria-label={files.length ? `${ATTACH}, ${files.length} attached` : ATTACH}
          title={ATTACH}
          onClick={() => pickRef.current?.click()}
        >
          <Icon name="file" />
        </button>
        <input
          ref={pickRef}
          className="vh"
          type="file"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            attach(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {aside}
      </div>
      <div className={['pf-later', laterOn ? 'on' : '', laterBad ? 'bad' : '', laterNudgeCls].filter(Boolean).join(' ')} id="u-later" inert={!laterOn} aria-hidden={!laterOn || undefined}>
        <input
          className="chip"
          type="date"
          aria-label="Day"
          title="Day"
          aria-invalid={laterBad ? true : undefined}
          aria-describedby={laterBad ? 'u-form-note' : undefined}
          min={later ? dayKey(today) : undefined}
          max={later ? dayKey(today + MAX_DAYS * DAY_MS) : undefined}
          value={day}
          onChange={(e) => {
            setDay(e.target.value)
            setNote(null)
          }}
        />
        <TimeField
          value={time}
          min={later && day === dayKey(today) ? timeKey(today) : undefined}
          invalid={!!laterBad}
          describedBy={laterBad ? 'u-form-note' : undefined}
          onChange={(v) => {
            setTime(v)
            setNote(null)
          }}
        />
      </div>
    </form>
  )
}
