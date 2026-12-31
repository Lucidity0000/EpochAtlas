import React, { useState } from 'react'
import { FileInput } from 'lucide-react'
import { Btn, Modal, PathField, Select, useApp } from './ui.jsx'

export function ManagerImport() {
  const { call, close, select, location, message } = useApp()
  const [preview, set] = useState()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function inspect(file, source) {
    wait(true)
    fail('')
    try {
      set({ ...(await call('catalog.previewImport', { file, source })), file })
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  async function apply() {
    const { file, source, target, fingerprint } = preview
    wait(true)
    fail('')
    try {
      const added = await call('catalog.import', { file, source, target, fingerprint, confirm: true })
      select(added.id)
      message('Imported ' + added.name + ' as a separate project')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Import ML Experiment Manager" close={close}>
      {preview ? (
        <>
          <p className="muted" style={{ overflowWrap: 'anywhere' }}>
            {preview.file}
          </p>
          {preview.ids.length > 1 && (
            <label>
              Source project
              <Select
                options={preview.ids.map((id) => [id, id])}
                value={preview.source}
                disabled={busy}
                onChange={(e) => inspect(preview.file, e.target.value)}
              />
            </label>
          )}
          <div className="next" aria-live="polite">
            <h3>{preview.name}</h3>
            <p>
              {Object.entries(preview.counts)
                .map(([k, v]) => v.toLocaleString() + ' ' + k)
                .join(' · ')}
            </p>
            <small>
              {preview.existing ? 'Already imported' : 'New project ID'} · {preview.target}
            </small>
          </div>
          {!preview.existing && (
            <p>
              Review free text before sharing. Files will be offline and agent access will be disabled.
              Private records, commands, active jobs, credentials and archive permissions stay in the original
              catalog.
            </p>
          )}
          {preview.warnings.map((w) => (
            <div className="warn" key={w}>
              {w}
            </div>
          ))}
          <div className="row wrap">
            <Btn
              disabled={busy}
              onClick={() => {
                set(null)
                fail('')
              }}
            >
              Change file
            </Btn>
            {preview.existing ? (
              <Btn tone="primary" onClick={() => select(preview.target)}>
                Open imported project
              </Btn>
            ) : (
              <Btn tone="primary" icon={FileInput} disabled={busy || !!error} onClick={apply}>
                Import as new project
              </Btn>
            )}
          </div>
        </>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            inspect(new FormData(e.currentTarget).get('file'))
          }}
        >
          <p>
            Choose a version 0.1 SQLite catalog or a portable JSON revision. Previewing reads the selected
            project without modifying either catalog.
          </p>
          <PathField
            file
            name="file"
            initial={location.legacy || ''}
            label="Source file"
            placeholder="Absolute path to catalog.sqlite or a .json export"
          />
          <div>
            <button className="btn primary" type="submit" disabled={busy}>
              Preview import
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
