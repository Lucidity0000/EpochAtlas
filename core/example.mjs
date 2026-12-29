import { randomUUID } from 'node:crypto'
export const now = () => new Date().toISOString()
export const id = () => randomUUID()
export function project(name, objective = '', key = id()) {
  if (!name?.trim()) throw Error('A project needs a name')
  return {
    id: key,
    name: name.trim(),
    objective,
    brief: '',
    next: '',
    metric: 'val_accuracy',
    metrics: [
      { key: 'val_accuracy', name: 'Validation accuracy', direction: 'max', precision: 1, unit: '%' },
      { key: 'val_loss', name: 'Validation loss', direction: 'min', precision: 3, unit: '' },
      { key: 'val_macro_f1', name: 'Macro F1', direction: 'max', precision: 1, unit: '%' },
    ].map((m) => ({ ...m, aggregation: 'best', split: 'validation', version: 1, source: 'project' })),
    runs: [],
    notes: [],
    plots: [],
    roots: [],
    jobs: [],
    transfers: [],
    archives: [],
    events: [],
    settings: {},
    created: now(),
    updated: now(),
  }
}
export function example(key = 'transformer') {
  const p = project(
    'Transformer Lab',
    'Improve text classification accuracy on the AG News validation set.',
    key,
  )
  p.example = true
  p.baseline = 'R005'
  p.starred = true
  p.brief =
    'Extending training to 100 epochs improved peak validation accuracy by 1.2 percentage points. Accuracy peaked at epoch 75, while macro F1 kept improving through epoch 100.'
  p.next = 'Repeat with three matched seeds and compare epochs 75 and 100.'
  const ago = (h) => new Date(Date.now() - h * 3600000).toISOString()
  const data = [
    [
      'R004',
      'Dropout regularization',
      'Added dropout to reduce overfitting.',
      null,
      50,
      3.2,
      [
        76, 80, 82.2, 84.1, 83.6, 86.5, 87.5, 88, 89.2, 89.6, 89.2, 90, 90.7, 91, 91.6, 91.4, 92.1, 91.9,
        91.7, 91.5, 91.3,
      ],
    ],
    [
      'R005',
      'AdamW optimizer',
      'Changed the optimizer to AdamW.',
      'R004',
      50,
      3.6,
      [
        77, 81, 83.6, 85, 86.3, 86.9, 88, 89, 89.3, 90.1, 90, 91.3, 91.6, 92, 91.9, 92.6, 92.9, 92.7, 93.4,
        93.6, 93.2,
      ],
    ],
    [
      'R006',
      'Longer training',
      'Trained from scratch for 100 epochs. Accuracy peaked at epoch 75.',
      'R005',
      100,
      7.8,
      [
        78.1, 82, 84.7, 85.3, 87.9, 89.2, 89, 90.6, 91.1, 92.3, 92.9, 92.5, 93.6, 93.4, 94.1, 94.8, 94.2,
        94.6, 94.1, 94.3, 94.5,
      ],
    ],
    [
      'R007',
      'Higher learning rate',
      'Increased the learning rate. Loss diverged at epoch 12.',
      'R005',
      12,
      0.6,
      [],
    ],
  ]
  for (let [i, [rid, name, brief, parent, epochs, gpuHours, acc]] of data.entries()) {
    const config = {
      optimizer: i ? 'AdamW' : 'Adam',
      dropout: 0.3,
      learning_rate: i === 3 ? 0.005 : 0.0005,
      epochs: i === 3 ? 100 : epochs,
    }
    const r = {
      id: rid,
      name,
      brief,
      parent,
      relation: 'recipe',
      experiment: name,
      source: 'PyTorch',
      author: i === 2 ? 'Codex' : 'Researcher',
      status: i === 3 ? 'failed' : 'completed',
      tags: ['transformer', 'text classification'],
      location: [0, 3].includes(i) ? 'Windows' : 'WSL Ubuntu',
      dataset: 'AG News v1',
      split: 'validation A',
      preprocessing: 'tokenizer v2',
      evaluation: 'accuracy-v1',
      environment: 'Python 3.12 · PyTorch 2.5',
      hardware: 'RTX 4090',
      precision: 'FP32',
      protocol: 'Timed full training run v1',
      config,
      observed: { ...config },
      seed: 42,
      created: ago(70 - i * 21),
      ended: ago(70 - i * 21 - gpuHours),
      duration: gpuHours * 3600,
      gpuHours,
      vram: 7.2 + i * 0.1,
      command: 'python train.py --epochs ' + config.epochs + ' --seed 42',
      revision: i ? '513aad2' : '47de820',
      starred: i === 2,
      points: [],
      checkpoints: [],
      files: [],
      dependencies: [],
      error: i === 3 ? 'Non-finite loss at epoch 12' : undefined,
    }
    for (let [j, value] of acc.entries()) {
      const epoch = Math.round((epochs * j) / 20),
        k = epoch / 25 - 1
      const values = {
        val_accuracy: value,
        val_loss:
          i === 2 && Number.isInteger(k) && k >= 0
            ? [0.378, 0.239, 0.172, 0.196][k]
            : +Math.max(0.12, (99 - value) * 0.042).toFixed(3),
        val_macro_f1:
          i === 2 && Number.isInteger(k) && k >= 0 ? [86.6, 90.2, 92.3, 92.7][k] : +(value - 2.7).toFixed(1),
      }
      const pt = {
        epoch,
        step: epoch * 200,
        elapsed: (epoch / epochs) * r.duration,
        time: new Date(Date.parse(r.created) + (epoch / epochs) * r.duration * 1000).toISOString(),
        values,
      }
      if (epoch > 0 && (i === 2 ? epoch % 25 === 0 : value === Math.max(...acc) || epoch === epochs)) {
        const cid = rid + '-E' + epoch,
          backed = i === 2 && epoch === 25
        const files = ['weights', 'state'].map((role, z) => {
          const name = role + '.safetensors',
            fid = cid + '-' + role
          return {
            id: fid,
            identity: fid,
            name,
            path: (i ? '/home/ml/' : 'D:/ML/') + rid + '/epoch-' + epoch + '/' + name,
            volume: r.location,
            role,
            size: (z ? 7.2 : 2.4) * 1e9,
            status: 'local',
            verified: backed,
            remoteId: backed ? 'demo-' + fid : undefined,
            demo: true,
          }
        })
        r.checkpoints.push({
          id: cid,
          epoch,
          step: pt.step,
          files,
          complete: true,
          inference: true,
          resumable: true,
          brief: epoch === 75 ? 'Best validation accuracy' : '',
          dependencies: [],
          starred: epoch === 75,
        })
        pt.checkpoint = cid
      }
      r.points.push(pt)
    }
    if (i === 3) r.points = [{ epoch: 12, values: { val_loss: 'NaN' } }]
    p.runs.push(r)
  }
  p.notes.push({
    id: id(),
    subject: 'R006',
    author: 'Codex',
    text: p.brief,
    created: ago(18),
    verdict: 'supported',
    next: p.next,
    evidence: [
      { run_id: 'R005', metric: 'val_accuracy', selection: 'best', value: 93.6 },
      { run_id: 'R006', metric: 'val_accuracy', epoch: 75, value: 94.8 },
      { run_id: 'R006', metric: 'val_macro_f1', epoch: 100, value: 92.7 },
    ],
  })
  return p
}
