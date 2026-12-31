import React, { useState, useContext, useId, useLayoutEffect, useRef } from 'react'
import { X, ChevronDown, FolderOpen, Check, Copy, LoaderCircle } from 'lucide-react'
export const AppContext = React.createContext()
export const useApp = () => useContext(AppContext)
const secret = location.hash.slice(1) || sessionStorage.getItem('key')
sessionStorage.setItem('key', secret)
history.replaceState(null, '', location.pathname)
export async function api(project, action, args = {}, signal) {
  const response = await fetch('/api', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-MLM': secret },
    body: JSON.stringify({ project, action, args }),
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error || 'Local service is unavailable')
  return data
}
export const toggle = (items, id) => (items.includes(id) ? items.filter((v) => v !== id) : [...items, id])
export const date = (s) =>
  s
    ? new Date(s).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—'
export function ago(s) {
  const h = (Date.now() - Date.parse(s)) / 36e5
  return !s
    ? '—'
    : h < 1
      ? Math.max(0, Math.floor(h * 60)) + 'm ago'
      : h < 24
        ? Math.floor(h) + 'h ago'
        : Math.floor(h / 24) + 'd ago'
}
export const label = (s) =>
  String(s || '')
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase())
export function Btn({ icon: Icon, children, tone = '', className = '', ...props }) {
  return (
    <button type="button" className={'btn ' + tone + ' ' + className} {...props}>
      {Icon && <Icon size={16} />}
      {children}
    </button>
  )
}
export function IconBtn({ icon: Icon, title, ...props }) {
  return (
    <button type="button" className="iconBtn" title={title} aria-label={title} {...props}>
      <Icon size={17} />
    </button>
  )
}
export function Select({ options, placeholder, ...props }) {
  return (
    <span className="select">
      <select {...props}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => {
          const [v, t] = Array.isArray(o) ? o : [o, label(o)]
          return (
            <option key={v} value={v}>
              {t}
            </option>
          )
        })}
      </select>
      <ChevronDown size={14} />
    </span>
  )
}
export function Title({ name, subtitle, children }) {
  return (
    <div className="title row">
      <div className="grow">
        <h1>{name}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  )
}
export function Card({ title, children, actions, className = '', ...props }) {
  return (
    <section className={'card ' + className} {...props}>
      {(title || actions) && (
        <div className="cardHead row">
          <h2 className="grow">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}
export function Empty({ children }) {
  return <div className="empty">{children}</div>
}
export function Status({ value }) {
  return (
    <span className={'status ' + String(value).toLowerCase().split(' ')[0]}>
      <i />
      {label(value || 'unknown')}
    </span>
  )
}
export function RunLink({ id, children }) {
  const { go } = useApp()
  return (
    <button className="link" onClick={() => go('Run', id)}>
      {children || id}
    </button>
  )
}
export function Json({ data }) {
  return <pre>{typeof data === 'string' ? data : (JSON.stringify(data, null, 2) ?? 'Unavailable')}</pre>
}
export function Table({ headers, rows, empty = 'No records yet' }) {
  return rows.length ? (
    <div className="tableWrap">
      <table>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((d, j) => (
                <td key={j}>{d ?? '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <Empty>{empty}</Empty>
  )
}
export function Tabs({ values, value, set }) {
  return (
    <div className="tabs">
      {values.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          className={v === value ? 'current' : ''}
          onClick={() => set(v)}
        >
          {v}
        </button>
      ))}
    </div>
  )
}
export function Modal({ title, close, children, wide = false, className = '' }) {
  const ref = useRef(),
    titleId = useId()
  // Close before React detaches the dialog so the browser can restore focus.
  useLayoutEffect(() => {
    const el = ref.current
    el.showModal()
    el.querySelector('[data-autofocus]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      className={wide ? 'wide' : className}
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Keep the native dialog in sync when the owner declines dismissal during a save.
        e.preventDefault()
        close()
      }}
    >
      <div className="row modalHead">
        <h2 className="grow" id={titleId}>
          {title}
        </h2>
        <IconBtn title="Close" icon={X} onClick={close} />
      </div>
      <div className="body stack">{children}</div>
    </dialog>
  )
}
export function CopyButton({ text }) {
  const [done, set] = useState(false)
  return (
    <Btn
      icon={done ? Check : Copy}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        set(true)
        setTimeout(() => set(false), 1200)
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </Btn>
  )
}
export function PathField({
  name = 'root',
  label = 'Folder',
  initial = '',
  required = true,
  file = false,
  placeholder = 'Absolute folder path',
}) {
  const { call, location } = useApp(),
    [v, set] = useState(initial)
  return (
    <label>
      {label}
      <div className="row">
        <input
          name={name}
          value={v}
          onChange={(e) => set(e.target.value)}
          required={required}
          placeholder={placeholder}
        />
        {location.picker && (
          <Btn
            icon={FolderOpen}
            onClick={async () => {
              const pick = await call('pick', { file })
              if (pick) set(pick)
            }}
          >
            Browse
          </Btn>
        )}
      </div>
    </label>
  )
}
export function Form({ fields, submit = 'Save', save, children, footer, ref }) {
  const [busy, set] = useState(false),
    [err, error] = useState('')
  return (
    <form
      ref={ref}
      aria-busy={busy}
      className="stack"
      onInput={(e) =>
        fields.find(([key]) => key === e.target.name)?.[6]?.(new FormData(e.currentTarget), e.currentTarget)
      }
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        const data = Object.fromEntries(new FormData(e.currentTarget))
        error('')
        set(true)
        try {
          for (let [k, , t] of fields) {
            if (t === 'check') data[k] = !!data[k]
            if (t === 'number') data[k] = data[k] === '' ? undefined : Number(data[k])
            if (t === 'json') data[k] = JSON.parse(data[k] || '{}')
            if (t === 'tags')
              data[k] = data[k]
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean)
          }
          await save(data)
        } catch (e) {
          error(e.message)
        } finally {
          set(false)
        }
      }}
    >
      {children}
      {fields.map(([k, l, t, v, placeholder, required], i) =>
        t === 'path' || t === 'file' ? (
          <PathField file={t === 'file'} name={k} label={l} initial={v} key={k} required={required} />
        ) : (
          <label className={t === 'check' ? 'check' : ''} key={k}>
            {t !== 'check' && l}
            {Array.isArray(t) ? (
              <Select options={t} name={k} defaultValue={v} />
            ) : t === 'text' || t === 'json' ? (
              <textarea
                name={k}
                defaultValue={t === 'json' ? JSON.stringify(v, null, 2) : v}
                required={required}
                placeholder={placeholder}
                rows={3}
              />
            ) : t === 'check' ? (
              <>
                <input type="checkbox" name={k} defaultChecked={v} />
                {l}
              </>
            ) : (
              <input
                data-autofocus={!i && t !== 'fixed' ? '' : undefined}
                readOnly={t === 'fixed'}
                name={k}
                defaultValue={v}
                step="any"
                type={t === 'number' ? 'number' : t === 'password' ? 'password' : 'text'}
                placeholder={placeholder}
                required={required}
              />
            )}
          </label>
        ),
      )}
      {fields.some((v) => v[6]) && <output className="muted" aria-live="polite" />}
      {footer}
      {err && (
        <div role="alert" className="warn">
          {err}
        </div>
      )}
      <div className="row end">
        <Btn tone="primary" disabled={busy} type="submit" icon={busy ? LoaderCircle : Check}>
          {submit}
        </Btn>
      </div>
    </form>
  )
}
export function download(name, data, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
export const opts = (runs) => runs.map((r) => [r.id, r.id + ' · ' + (r.name || r.experiment)])
export function CheckBox({ checked, change, children, ...props }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={change} {...props} />
      {children}
    </label>
  )
}
