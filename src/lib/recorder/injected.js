(() => {
  if (window.__bugreelInstalled) return;
  window.__bugreelInstalled = true;
  if (window !== window.top) {
    // Frames are not recorded. The server reports the action as missed; nothing about it is read here.
    for (const type of ['click', 'input', 'change', 'keydown']) document.addEventListener(type, event => {
      if (event.isTrusted && event.key !== 'Tab') window.__bugreelCapture({ type: 'missed' }).catch(() => {});
    }, true);
    return;
  }
  if (performance.getEntriesByType('navigation')[0]?.type === 'reload') window.__bugreelCapture({ type: 'reload' }).catch(() => {});
  let pending = Promise.resolve();
  let clickedSubmitter = null;
  let lastInput = null;
  let activations = 0;
  const TEXT_TYPES = ['text', 'search', 'email', 'url', 'tel', 'number'];
  const isChoice = element => element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type);
  const trim = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const sensitive = element => element.matches('input[type="password"], input[type="hidden"], input[type="file"], [autocomplete="cc-number"], [autocomplete="cc-csc"], [data-private]');
  // Label text without the text of controls inside it (a wrapping label would otherwise include every option).
  function labelText(element) {
    const label = element.labels?.[0];
    if (!label) return '';
    const copy = label.cloneNode(true);
    copy.querySelectorAll('select, textarea, script, style').forEach(node => node.remove());
    return trim(copy.textContent);
  }
  function identify(element) {
    const info = { tag: element.tagName.toLowerCase(), testId: element.getAttribute('data-testid') || undefined, id: element.id || undefined, name: element.getAttribute('name') || undefined, ariaLabel: element.getAttribute('aria-label') || undefined, placeholder: element.getAttribute('placeholder') || undefined, text: trim(element.innerText), inputType: element.getAttribute('type') || undefined };
    const labelled = isChoice(element) || element instanceof HTMLSelectElement;
    if (labelled) info.text = labelText(element) || undefined;
    const unique = css => document.querySelectorAll(css).length === 1;
    let selector;
    if (info.testId && unique(`[data-testid="${CSS.escape(info.testId)}"]`)) selector = { kind: 'testId', value: info.testId, confidence: 'stable' };
    else if (info.id && unique(`#${CSS.escape(info.id)}`)) selector = { kind: 'id', value: info.id, confidence: 'stable' };
    else if (info.ariaLabel && unique(`[aria-label="${CSS.escape(info.ariaLabel)}"]`)) selector = { kind: 'label', value: info.ariaLabel, confidence: 'stable' };
    else if (info.placeholder && unique(`[placeholder="${CSS.escape(info.placeholder)}"]`)) selector = { kind: 'placeholder', value: info.placeholder, confidence: 'stable' };
    else if (info.name && unique(`${info.tag}[name="${CSS.escape(info.name)}"]`)) selector = { kind: 'css', value: `${info.tag}[name="${CSS.escape(info.name)}"]`, confidence: 'stable' };
    else if (isChoice(element) && info.name && unique(`input[name="${CSS.escape(info.name)}"][value="${CSS.escape(element.value)}"]`)) selector = { kind: 'css', value: `input[name="${CSS.escape(info.name)}"][value="${CSS.escape(element.value)}"]`, confidence: 'stable' };
    else if (labelled && info.text && !element.labels[0].querySelector('select') && [...document.querySelectorAll('label')].filter(node => trim(node.textContent) === info.text).length === 1) selector = { kind: 'label', value: info.text, confidence: 'fallback' };
    else if (info.text && ['button', 'a'].includes(info.tag) && [...document.querySelectorAll(info.tag)].filter(node => trim(node.innerText) === info.text).length === 1) selector = { kind: 'text', value: info.text, confidence: 'fallback' };
    return { element: info, selector };
  }
  function send(payload) {
    const event = { timestamp: new Date().toISOString(), ...payload, url: location.href };
    pending = pending.then(() => window.__bugreelCapture(event)).catch(() => {});
  }
  // Reports an action that will not be replayed. Descriptions name the control and never include what was typed.
  const missed = (description, timestamp) => send({ type: 'missed', description, ...(timestamp ? { timestamp } : {}) });
  const nameOf = element => {
    const name = trim(element.getAttribute('aria-label') || labelText(element) || element.getAttribute('name') || element.getAttribute('data-testid') || element.id || element.tagName.toLowerCase()).slice(0, 60);
    return `"${name}"`;
  };
  document.addEventListener('click', event => {
    activations += 1;
    const element = event.target instanceof Element ? event.target.closest('button, a, input, textarea, select, [role="button"]') : null;
    if (!element) {
      // Clicking a label clicks its control next, and that click is the one recorded.
      if (event.isTrusted && event.target instanceof Element && !event.target.closest('label')?.control) missed(`Click on ${nameOf(event.target)} (not a button, link, or form control)`);
      return;
    }
    if (element.closest('[data-bugreel-control]')) return;
    if (sensitive(element)) {
      if (isChoice(element) || element.tagName === 'BUTTON' || element.tagName === 'A') missed(`Click on ${nameOf(element)} (private)`);
      return;
    }
    if ((element.tagName === 'BUTTON' && element.type === 'submit') || (element.tagName === 'INPUT' && element.type === 'submit')) {
      clickedSubmitter = element;
      setTimeout(() => { clickedSubmitter = null; }, 0);
    }
    send({ type: 'click', ...(isChoice(element) ? { checked: element.checked } : {}), ...identify(element) });
  }, true);
  for (const type of ['input', 'change']) document.addEventListener(type, event => {
    const element = event.target;
    if (!(element instanceof Element)) return;
    if (element instanceof HTMLSelectElement) {
      if (type === 'input') return;
      if (sensitive(element)) return missed(`Selection in ${nameOf(element)} (private)`);
      if (element.multiple) return missed(`Selection in ${nameOf(element)} (multiple choices)`);
      // selectOption() matches a value or a label, so an ambiguous value could choose a different option.
      if ([...element.options].filter(option => option.value === element.value || option.label === element.value).length !== 1) return missed(`Selection in ${nameOf(element)} (option cannot be identified)`);
      send({ type: 'select', value: element.value, ...identify(element) });
      return;
    }
    // Checkboxes and radio buttons are recorded from their click.
    if (isChoice(element)) return;
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) return missed(`Editing ${nameOf(element)} (rich text or custom control)`);
    if (sensitive(element)) return missed(element.type === 'file' ? `File chosen in ${nameOf(element)}` : `Text entered in ${nameOf(element)} (password or private field, never recorded)`);
    if (element instanceof HTMLInputElement && !TEXT_TYPES.includes(element.type)) return missed(`Value set in ${nameOf(element)} (${element.type} field)`);
    if (element.value.length > 2000) missed(`Text beyond 2,000 characters in ${nameOf(element)}`);
    lastInput = element;
    send({ type, value: element.value.slice(0, 2000), ...identify(element) });
  }, true);
  document.addEventListener('submit', event => {
    activations += 1;
    const target = lastInput && event.target.contains(lastInput) ? lastInput : event.target.querySelector('input:not([type="hidden"]):not([type="password"])');
    if (!target || sensitive(target)) {
      if (!clickedSubmitter || event.submitter !== clickedSubmitter) missed('Form submission from the keyboard');
      return;
    }
    send({ type: 'submit', viaClick: !!clickedSubmitter && event.submitter === clickedSubmitter, ...identify(target) });
  }, true);
  for (const [type, description] of [['dblclick', 'Double-click'], ['contextmenu', 'Right-click'], ['dragstart', 'Drag and drop']]) document.addEventListener(type, event => {
    // Inside a text field these only select or paste text, and the edit is recorded on its own.
    if (event.isTrusted && event.target instanceof Element && !event.target.matches('input, textarea')) missed(`${description} on ${nameOf(event.target)}`);
  }, true);
  // Keys the page reacts to are not replayed. The key itself is named only when it cannot be typed text.
  document.addEventListener('keydown', event => {
    if (!event.isTrusted || event.isComposing || !(event.target instanceof Element) || ['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(event.key)) return;
    const element = event.target;
    const timestamp = new Date().toISOString();
    const before = activations;
    const text = element instanceof HTMLInputElement && !['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file'].includes(element.type);
    const native = element.isContentEditable || element.matches('button, a[href], input, textarea, select, summary');
    const typed = event.key.length === 1;
    setTimeout(() => {
      const unhandledEnter = event.key === 'Enter' && text && activations === before;
      const shortcut = !native && ((typed && !event.ctrlKey && !event.metaKey) || event.key === 'Enter');
      if (event.defaultPrevented || event.key === 'Escape' || unhandledEnter || shortcut) missed(`${typed ? 'A key' : event.key} pressed on ${nameOf(element)}`, timestamp);
    }, 60);
  }, true);
  window.__bugreelFlush = () => pending;
})();
