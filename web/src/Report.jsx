import React, { useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import { Btn, CheckBox, Modal, Select, download, toggle } from './ui.jsx'
import { clean, reportChoices, reportHTML } from '../../core/report.mjs'

function recipe(r) {
  const fields = [
    ['Revision', r.revision],
    ['Environment', r.environment],
    ['Seed', r.seed],
    ['Evaluation', r.evaluation],
    ['Command', typeof r.command === 'string' ? r.command : undefined],
  ].filter(([, v]) => v != null && ['string', 'number'].includes(typeof v))
  return [r.id, ...fields.map(([name, value]) => name + ' · ' + clean(value))].join('\n')
}
export function Report({ snapshot, close }) {
  const { q, p, rows } = snapshot
  const choices = useMemo(() => reportChoices(p, q, rows), [snapshot])
  const [options, set] = useState({
    title: q.name || 'Experiment report',
    notes: q.reportDraft ? clean(q.reportDraft) : '',
    settings: [],
    conclusions: [],
    reproduce: '',
    compare: false,
    links: [],
    baseline: q.runs.includes(p.baseline) ? p.baseline : q.runs[0],
  })
  const change = (key, value) => set((o) => ({ ...o, [key]: value }))
  const [url, editURL] = useState('')
  const [expanded, expand] = useState(false)
  const valid =
    /^https:\/\/drive\.google\.com\/(?:file\/d\/[a-z0-9_-]{8,}(?:\/view)?|open\?id=[a-z0-9_-]{8,})$/i.test(
      url,
    )
  const html = useMemo(() => reportHTML(snapshot, options), [snapshot, options])
  const addLink = (link) => {
    if (!options.links.some((l) => l.url === link.url)) change('links', [...options.links, link])
    editURL('')
  }
  return (
    <Modal title="Review offline report" wide close={close}>
      <p>
        Review the exact HTML below. The plot and its observations are included. Extra fields, settings and
        links are opt-in.
      </p>
      <label>
        Title
        <input value={options.title} onChange={(e) => change('title', e.target.value)} />
      </label>
      <label>
        Approved notes
        <textarea
          rows={3}
          placeholder="Describe the finding, caveats and next steps…"
          value={options.notes}
          onChange={(e) => change('notes', e.target.value)}
        />
      </label>
      <div className="row wrap">
        {choices.brief && (
          <Btn
            onClick={() => change('notes', [options.notes, clean(choices.brief)].filter(Boolean).join('\n'))}
          >
            Include project brief
          </Btn>
        )}
        {q.runs.length > 1 && (
          <>
            <CheckBox checked={options.compare} change={() => change('compare', !options.compare)}>
              Compare against
            </CheckBox>
            <Select
              aria-label="Report baseline"
              value={options.baseline}
              options={q.runs.map((id) => [id, id])}
              onChange={(e) => change('baseline', e.target.value)}
            />
          </>
        )}
      </div>
      {!q.frozen && (
        <details onToggle={(e) => expand(e.currentTarget.open)}>
          <summary>Configuration, conclusions and reproduction</summary>
          <div className="stack">
            {!!choices.settings.length && (
              <>
                <h3>Configuration fields</h3>
                <div className="row wrap">
                  {choices.settings.map((key) => (
                    <CheckBox
                      key={key}
                      checked={options.settings.includes(key)}
                      change={() => change('settings', toggle(options.settings, key))}
                    >
                      {key}
                    </CheckBox>
                  ))}
                </div>
              </>
            )}
            {!!choices.notes.length && (
              <>
                <h3>Researcher and agent conclusions</h3>
                {choices.notes.map((note) => (
                  <CheckBox
                    key={note.id}
                    checked={options.conclusions.includes(note.id)}
                    change={() => change('conclusions', toggle(options.conclusions, note.id))}
                  >
                    {note.author} · {clean(note.text)}
                  </CheckBox>
                ))}
              </>
            )}
            {expanded && (
              <label>
                Reproduction instructions
                <textarea
                  rows={4}
                  placeholder="List reviewed commands, versions and dependencies."
                  value={options.reproduce}
                  onChange={(e) => change('reproduce', e.target.value)}
                />
              </label>
            )}
            <div className="row wrap">
              {choices.runs.map((r) => (
                <Btn
                  key={r.id}
                  onClick={() =>
                    change('reproduce', [options.reproduce, recipe(r)].filter(Boolean).join('\n\n'))
                  }
                >
                  Add recipe for {r.id}
                </Btn>
              ))}
            </div>
            <small>
              Review commands and notes for personal information. Automatic redaction cannot identify every
              sensitive value.
            </small>
          </div>
        </details>
      )}
      <details>
        <summary>Optional Google Drive links ({options.links.length})</summary>
        <div className="stack">
          <p className="muted small">
            Adding a link does not upload files or grant access. Only approved drive.google.com file URLs are
            allowed.
          </p>
          {choices.links
            .filter((l) => !options.links.some((z) => z.url === l.url))
            .map((l) => (
              <Btn key={l.id} onClick={() => addLink(l)}>
                Include {l.checkpoint} · {l.url}
              </Btn>
            ))}
          <div className="row">
            <input
              aria-label="Drive URL"
              value={url}
              onChange={(e) => editURL(e.target.value.trim())}
              placeholder="https://drive.google.com/file/d/…/view"
            />
            <Btn disabled={!valid} onClick={() => addLink({ url, checkpoint: 'Reference' })}>
              Add link
            </Btn>
          </div>
          {options.links.map((l) => (
            <div key={l.url} className="row wrap">
              <span className="grow">{l.url}</span>
              <Btn
                onClick={() =>
                  change(
                    'links',
                    options.links.filter((z) => z !== l),
                  )
                }
              >
                Remove
              </Btn>
            </div>
          ))}
        </div>
      </details>
      <iframe title="Report preview" sandbox="" className="report-preview" srcDoc={html} />
      <div className="row spread wrap">
        <small>{rows.length} observations · No network access required</small>
        <Btn
          tone="primary"
          icon={Download}
          onClick={() => {
            download('report.html', html, 'text/html')
            close()
          }}
        >
          Save offline HTML
        </Btn>
      </div>
    </Modal>
  )
}
