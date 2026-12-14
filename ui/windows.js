/* FluxDesk · detached hosts. The native label, not a URL parameter, decides
   whether this is a task. All jobs and settings still belong to Rust. */
(() => {
  'use strict';
  const host = window.__TAURI__?.window?.getCurrentWindow?.();
  const label = host?.label || '';
  const isTask = /^task-(add|progress)-/.test(label);
  const isEntry = label.startsWith('task-add-');
  const stages = new Set(['add', 'confirm', 'progress', 'complete']);
  const root = document.documentElement;
  if (isTask) root.dataset.window = 'task';
  let api, currentStage, task, resize = Promise.resolve(), channel;
  let launching = 0, closeTimer, failed = false, closing = false;
  const text = (fa, en) => root.lang === 'en' ? en : fa;

  // Share invalidations only: no URI, password or job data crosses this channel.
  // The periodic snapshot remains a fallback, including when a view is hidden.
  const writes = new Set(['save_settings','save_queues','add_job','update_job','job_action','queue_action']);
  function changed(command) {
    if (!channel || !writes.has(command)) return;
    try { channel.postMessage(command.startsWith('save_') ? 'config' : 'jobs'); } catch {}
  }
  function init(bridge) {
    api = bridge;
    if (!host || !window.BroadcastChannel) return;
    channel = new BroadcastChannel('fluxdesk-local-refresh-v3');
    channel.onmessage = ({data}) => {
      if (data === 'jobs' || data === 'config') void api.refresh(data === 'config');
    };
    window.addEventListener('pagehide', () => channel.close(), {once:true});
  }

  function shouldRoute(name) {
    if (!host || !api || !['add','progress','complete'].includes(name)) return false;
    // A user can click the toolbar while the first settings snapshot is in flight.
    // The desktop label suffices here; only an explicit false disables detaching.
    if (api.getState().settings.nativeTaskWindows === false) return false;
    return (name === 'add' && label === 'main') ||
      (['progress','complete'].includes(name) && (label === 'main' || isEntry));
  }

  function failure(error) {
    if (!isTask) { api.toast(String(error?.message || error), 'error'); return; }
    failed = true;
    clearTimeout(closeTimer);
    const section = document.createElement('section');
    section.className = 'task-error';
    section.setAttribute('role','alert');
    const message = document.createElement('p');
    message.textContent = String(error?.message || error);
    const close = document.createElement('button');
    close.className = 'btn primary';
    close.textContent = text('بستن پنجره','Close window');
    close.onclick = () => host.close();
    section.append(message, close);
    document.querySelector('.task-error')?.remove();
    document.body.append(section);
    close.focus();
  }

  async function launch(kind, data) {
    // Transfer IDs, not Job records. Auth is only a checkbox preference.
    const request = kind === 'add'
      ? {kind, url: data.url || '', category: data.category?.id || data.category || undefined,
          queue: data.queue?.id || data.queue || undefined, auth: !!data.auth}
      : {kind, jobId: data.job?.id, ...(kind === 'progress' && data.tab ? {tab:data.tab} : {})};
    launching++;
    try {
      await api.invoke('open_task_window', {request});
      return true;
    } catch (error) {
      if (isTask && document.querySelector('dialog[open]')) api.toast(String(error),'error');
      else failure(error);
      return null;
    } finally {
      launching--;
      if (isTask) sync();
    }
  }

  // Each primary form occupies its own native client area (not a modal of the
  // manager). Small child prompts, such as Cancel?, stay modal to that form.
  function isRoot(name) { return isTask && stages.has(name); }
  function sync() {
    if (!isTask || !task || failed || closing) return;
    clearTimeout(closeTimer);
    const forms = Array.from(document.querySelectorAll('dialog[open][data-task-root]'));
    const active = forms.at(-1);
    for (const item of forms) {
      const returning = item.hidden && item === active;
      item.inert = item !== active;
      item.hidden = item !== active;
      if (returning) item.querySelector('[autofocus]')?.focus({preventScroll:true});
    }
    if (active) {
      const stage = active.dataset.dialog;
      if (stage !== currentStage) {
        currentStage = stage;
        root.dataset.stage = stage;
        // Serialize rapid Back ↔ Next transitions to keep title and size in sync.
        resize = resize.then(() => {
          if (currentStage === stage && !closing) return api.invoke('set_task_stage', {stage});
        }).catch(e => api.toast(String(e), 'error'));
      }
      return;
    }
    if (launching) return;
    // Let a synchronous progress → complete replacement or a pending native
    // launch take ownership before dismissing the previous form.
    closeTimer = setTimeout(() => {
      if (launching || failed || closing || document.querySelector('dialog[open]')) return;
      closing = true;
      host.close().catch(failure);
    }, 40);
  }

  async function boot() {
    try {
      task = await api.invoke('task_context');
      const state = api.getState();
      if (task.kind === 'add') {
        void api.open('add', {url:task.url || '', category:task.category, queue:task.queue, auth:task.auth});
      } else {
        const job = state.jobs.find(j => j.id === task.jobId);
        if (!job) throw Error(text('این دانلود دیگر در فهرست نیست.','This download is no longer listed.'));
        void api.open(task.kind, {job, tab:task.tab || undefined});
      }
      if (!document.querySelector('dialog[open][data-task-root]')) {
        throw Error(text('پنجرهٔ دانلود باز نشد.','The download form could not be opened.'));
      }
    } catch (error) { failure(error); }
  }

  function reconcile(jobs) {
    if (!task?.jobId || failed || closing || jobs.some(j => j.id === task.jobId)) return;
    // Removing a row in the manager must not leave a stale, operable window.
    closing = true;
    host.close().catch(failure);
  }

  window.FluxTasks = Object.freeze({isTask, isRoot, shouldRoute, init, boot, launch, sync, changed, reconcile});
})();
