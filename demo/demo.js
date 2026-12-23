const $ = (selector) => document.querySelector(selector)
const workflow = JSON.parse($('#data').textContent)
const modes = [...document.querySelectorAll('.modes button')]
$('#config').textContent = workflow.config

function showFile(editor, text, name, step) {
  for (const line of text.split(/\r?\n/)) {
    const row = document.createElement('span')
    row.textContent = line
    if (name === 'Profile.tsx' && line.includes('<button>')) {
      const start = line.indexOf('>') + 1
      const end = line.indexOf('</button>')
      const match = document.createElement('mark')
      match.textContent = line.slice(start, end)
      row.replaceChildren(line.slice(0, start), match, line.slice(end))
    } else if (name === 'edit.json' && /"(es|ja)":/.test(line)) {
      row.className = line.includes('""') ? 'review' : 'added'
    } else if (line.includes('"save":')) {
      if (name === 'en.json' || step.run?.command === 'mojilint apply edit.json')
        row.className = 'added'
      if (name === 'previous-en.json') row.className = 'removed'
    }
    editor.append(row)
  }
}

// Stack the steps in one grid cell so the tallest wrapped example sets the size.
function prepareStep(step) {
  const editor = document.createElement('pre')
  const files = Object.entries(step.files)
  for (const [name, text] of files) {
    if (files.length > 1) {
      const label = document.createElement('span')
      label.className = 'filename'
      label.textContent = name
      editor.append(label)
    }
    showFile(editor, text, name, step)
  }
  const terminal = document.createElement('div')
  if (step.run) {
    const command = document.createElement('code')
    command.textContent = step.run.command
    terminal.append(command)
  }
  const output = document.createElement('samp')
  output.textContent = step.run?.output || step.note
  terminal.append(output)
  $('#editors').append(editor)
  $('.terminal').append(terminal)
  return { step, editor, terminal }
}

const panels = modes.flatMap((tab) => workflow[tab.id].map(prepareStep))
const restartPauseMs = 400
const action = $('#action')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const ripple = document.createElement('span')
ripple.className = 'restart-ripple'
let restartTimer

function clearPause() {
  clearTimeout(restartTimer)
  ripple.getAnimations().forEach((animation) => animation.cancel())
  ripple.remove()
  action.style.removeProperty('background-color')
  action.removeAttribute('aria-disabled')
}

function shadeRestart(event, repeat) {
  if (reducedMotion.matches) return
  const { left, top, width, height } = action.getBoundingClientRect()
  const x = event.detail ? event.clientX - left : width / 2
  const y = event.detail ? event.clientY - top : height / 2
  const center = `at ${x}px ${y}px`
  const full = `circle(150% ${center})`
  if (repeat && ripple.isConnected) {
    // Keep the previous shade visible outside the expanding circle.
    action.style.backgroundColor = getComputedStyle(ripple).backgroundColor
  }
  ripple.getAnimations().forEach((animation) => animation.cancel())
  action.append(ripple)
  ripple.animate(
    [
      {
        clipPath: repeat ? `circle(0% ${center})` : full,
        backgroundColor: repeat ? '#999ba1' : '#b9bbc0',
      },
      { clipPath: full, backgroundColor: '#b9bbc0', offset: repeat ? 0.28 : 0 },
      { clipPath: full, backgroundColor: 'white' },
    ],
    { duration: restartPauseMs, fill: 'forwards' },
  )
}

function render() {
  clearPause()
  const { mode = 'check', index = 0 } = history.state || {}
  const steps = workflow[mode]
  const step = steps[index]
  for (const tab of modes) tab.setAttribute('aria-pressed', tab.id === mode)
  const files = Object.keys(step.files)
  $('#file').textContent = files.length === 1 ? files[0] : 'Catalogs'
  $('#step').textContent = index + 1 + ' / ' + steps.length
  for (const panel of panels) {
    panel.editor.inert = panel.terminal.inert = panel.step !== step
  }
  $('section').classList.toggle('warning', !!step.run?.exit)
  $('#previous').disabled = mode === 'check' && index === 0
  action.textContent = step.next
  action.classList.toggle('restart', step === panels.at(-1).step)
}

function show(mode, index) {
  history.replaceState({ ...history.state, mode, index }, '')
  render()
}
function move(direction) {
  const { mode = 'check', index = 0 } = history.state || {}
  const next = index + direction
  if (next >= 0 && next < workflow[mode].length) return show(mode, next)
  const tab = modes[modes.findIndex((button) => button.id === mode) + direction]
  if (!tab) return show('check', 0)
  show(tab.id, direction > 0 ? 0 : workflow[tab.id].length - 1)
}
for (const tab of modes) tab.onclick = () => show(tab.id, 0)
action.onclick = (event) => {
  const paused = action.hasAttribute('aria-disabled')
  if (!paused) move(1)
  // Only the final step needs a pause between taps.
  if (action.classList.contains('restart')) {
    clearTimeout(restartTimer)
    action.setAttribute('aria-disabled', 'true')
    shadeRestart(event, paused)
    restartTimer = setTimeout(clearPause, restartPauseMs)
  }
}
$('#previous').onclick = () => move(-1)
$('.theme-toggle').onclick = () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'
  if (history.state?.incoming) history.pushState({ ...history.state, incoming: null }, '')
  try {
    localStorage.setItem('mojilint:theme', next)
  } catch {}
  document.documentElement.dataset.theme = next
}
system.onchange = theme
window.onpopstate = () => {
  theme()
  render()
}
window.onpageshow = theme
$('.identity-link').onclick = (event) => {
  event.preventDefault()
  history.replaceState({ incoming: history.state?.incoming }, '', '/')
  render()
}

let timer
const install = $('#install')
install.onclick = async () => {
  const code = install.querySelector('code')
  const command = 'npm i -D mojilint'
  try {
    await navigator.clipboard.writeText(command)
    code.textContent = install.dataset.copied
    clearTimeout(timer)
    timer = setTimeout(() => (code.textContent = command), 1400)
  } catch {
    const range = document.createRange()
    range.selectNodeContents(code)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  }
}
for (const target of document.querySelectorAll('.identity img,footer small')) {
  let taps = 0
  let last = 0
  target.onclick = (event) => {
    taps = event.timeStamp - last < 450 ? taps + 1 : 1
    last = event.timeStamp
    if (taps === 3) {
      window.open(target.src || $('nav a').href, '_blank', 'noopener,noreferrer')
      taps = 0
    }
  }
}
render()
