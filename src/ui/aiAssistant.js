/**
 * AI House Planning Assistant UI Controller (§9, §10, §11, §12).
 *
 * Strictly communicates ONLY with our backend `/api/ai/*` endpoints.
 * NEVER stores API keys, NEVER calls Gemini or Groq directly, and ALWAYS
 * uses safe textContent rendering with explicit user Confirm/Cancel approval
 * before regenerating the 2D floor plan and 3D scene.
 */

const SUGGESTED_PROMPTS = Object.freeze([
  'Estimate construction cost',
  'Explain my room arrangement',
  'Check the Vastu placement',
  'Improve ventilation in the kitchen',
  'Increase the living room width',
  'Add an attached bathroom to Bedroom 2',
]);

export function initAiAssistant({
  getPlanContext,
  getCurrentInput,
  applyUpdatedPlan,
  canUndo,
  undoLastPlan,
}) {
  const openBtn = document.getElementById('btnOpenAiAssistant');
  const drawer = document.getElementById('aiAssistantDrawer');
  if (!openBtn || !drawer) return { notifyContextUpdated: () => {} };

  drawer.innerHTML = `
    <div class="ai-drawer-header">
      <div class="ai-title-wrap">
        <div class="ai-badge-dot" aria-hidden="true">AI</div>
        <div>
          <h2>AI House Planning Assistant</h2>
          <p id="aiPlanContextBadge" class="ai-ctx-badge">Synced with current plan</p>
        </div>
      </div>
      <div class="ai-header-controls">
        <button id="btnAiUndo" class="ai-mini-btn" type="button" disabled title="Restore previous valid plan">Undo</button>
        <button id="btnAiClear" class="ai-mini-btn" type="button" title="Clear conversation">Clear</button>
        <button id="btnAiAdmin" class="ai-mini-btn" type="button" title="Administrator API key check">Admin</button>
        <button id="btnAiClose" class="ai-close-btn" type="button" aria-label="Close assistant">✕</button>
      </div>
    </div>

    <div id="aiAdminPanel" class="ai-admin-panel" hidden>
      <div class="ai-admin-row">
        <input id="aiAdminToken" type="password" autocomplete="off" placeholder="Enter Admin Status Token" />
        <button id="btnAiAdminCheck" class="ai-mini-btn ai-mini-primary" type="button">Check Keys</button>
      </div>
      <div id="aiAdminStatusOut" class="ai-admin-status">Admin authorization required to view provider status.</div>
    </div>

    <div class="ai-suggestions" id="aiSuggestions"></div>

    <div id="aiMessages" class="ai-messages" role="log" aria-live="polite"></div>

    <form id="aiChatForm" class="ai-input-bar" novalidate>
      <div class="ai-input-wrap">
        <textarea id="aiMessageInput" rows="2" maxlength="1200" placeholder="Ask anything — construction cost, Vastu, room sizes, 3D guide, or layout changes..."></textarea>
        <div class="ai-input-meta">
          <span id="aiCharCount">0 / 1200</span>
          <span id="aiLoadingHint" class="ai-loading-hint" hidden>Assistant is thinking...</span>
        </div>
      </div>
      <button id="btnAiSend" class="btn btn-primary ai-send-btn" type="submit">Send</button>
    </form>
  `;

  const els = {
    ctxBadge: drawer.querySelector('#aiPlanContextBadge'),
    btnUndo: drawer.querySelector('#btnAiUndo'),
    btnClear: drawer.querySelector('#btnAiClear'),
    btnAdmin: drawer.querySelector('#btnAiAdmin'),
    btnClose: drawer.querySelector('#btnAiClose'),
    adminPanel: drawer.querySelector('#aiAdminPanel'),
    adminToken: drawer.querySelector('#aiAdminToken'),
    btnAdminCheck: drawer.querySelector('#btnAiAdminCheck'),
    adminOut: drawer.querySelector('#aiAdminStatusOut'),
    suggestions: drawer.querySelector('#aiSuggestions'),
    messages: drawer.querySelector('#aiMessages'),
    form: drawer.querySelector('#aiChatForm'),
    input: drawer.querySelector('#aiMessageInput'),
    charCount: drawer.querySelector('#aiCharCount'),
    loadingHint: drawer.querySelector('#aiLoadingHint'),
    btnSend: drawer.querySelector('#btnAiSend'),
  };

  let history = [];
  let inFlight = false;
  let activePreviewCard = null;
  let lastVersion = -1;

  function updateContextBadge() {
    const ctx = getPlanContext();
    if (ctx?.feasible && ctx.input) {
      els.ctxBadge.textContent =
        `Synced (v${ctx.planVersion}): ${ctx.input.plotWidth}×${ctx.input.plotLength} ${ctx.input.unit} · ` +
        `${String(ctx.input.facing).toUpperCase()} · ${ctx.input.floors} ${ctx.input.bhk}BHK`;
    } else {
      els.ctxBadge.textContent = `Synced (v${ctx?.planVersion ?? 0}): No valid plan generated`;
    }
    els.btnUndo.disabled = !canUndo();
  }

  function renderWelcome() {
    if (els.messages.children.length > 0) return;
    appendMessage('assistant',
      'Hello! I am your AI Assistant for Vastu Floor Plan Studio. Ask me anything — from quick greetings and estimated construction costs to Vastu rules, room dimensions, 3D views, or floor-plan modifications.'
    );
  }

  function dismissPendingPreview(reasonText = 'Cancelled') {
    if (!activePreviewCard) return;
    const { card, confirmBtn, cancelBtn, statusEl } = activePreviewCard;
    if (confirmBtn) confirmBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    if (statusEl) {
      statusEl.textContent = reasonText;
      statusEl.className = 'ai-preview-status ai-preview-muted';
    }
    card.dataset.resolved = 'true';
    activePreviewCard = null;
  }

  function renderSafeFormattedText(el, text) {
    el.innerHTML = '';
    const src = String(text ?? '');
    const parts = src.split(/(\*\*[^*\n]+\*\*)/g);
    for (const part of parts) {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        const strong = document.createElement('strong');
        strong.textContent = part.slice(2, -2);
        el.appendChild(strong);
      } else {
        const lines = part.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (i > 0) el.appendChild(document.createElement('br'));
          if (lines[i]) el.appendChild(document.createTextNode(lines[i]));
        }
      }
    }
  }

  function appendMessage(role, text, preview = null) {
    const row = document.createElement('div');
    row.className = `ai-msg ai-msg-${role}`;

    const bubble = document.createElement('div');
    bubble.className = 'ai-msg-bubble';
    renderSafeFormattedText(bubble, text);
    row.appendChild(bubble);

    if (preview && role === 'assistant') {
      dismissPendingPreview('Superseded by newer preview');
      const card = buildPreviewCard(preview);
      row.appendChild(card);
    }

    els.messages.appendChild(row);
    els.messages.scrollTop = els.messages.scrollHeight;
    return { row, bubble };
  }

  function buildPreviewCard(preview) {
    const card = document.createElement('div');
    card.className = 'ai-preview-card';

    const title = document.createElement('div');
    title.className = 'ai-preview-title';
    title.textContent = 'Proposed Floor-Plan Modification Preview';
    card.appendChild(title);

    const affected = document.createElement('div');
    affected.className = 'ai-preview-line';
    const affLabel = document.createElement('strong');
    affLabel.textContent = 'Affected spaces: ';
    affected.appendChild(affLabel);
    affected.appendChild(document.createTextNode((preview.affectedRooms || []).join(', ') || 'House layout'));
    card.appendChild(affected);

    const listLabel = document.createElement('div');
    listLabel.className = 'ai-preview-line';
    const reqStrong = document.createElement('strong');
    reqStrong.textContent = 'Requested changes:';
    listLabel.appendChild(reqStrong);
    card.appendChild(listLabel);

    const ul = document.createElement('ul');
    ul.className = 'ai-preview-list';
    for (const item of preview.requestedChanges || []) {
      const li = document.createElement('li');
      li.textContent = item;
      ul.appendChild(li);
    }
    card.appendChild(ul);

    if (Array.isArray(preview.tradeoffs) && preview.tradeoffs.length > 0) {
      const tr = document.createElement('div');
      tr.className = 'ai-preview-note';
      tr.textContent = `Impact: ${preview.tradeoffs.join(' ')}`;
      card.appendChild(tr);
    }

    const statusEl = document.createElement('div');
    statusEl.className = 'ai-preview-status';
    statusEl.textContent = `Constraint checks: ${preview.constraintStatus || 'Pending Confirmation'}`;
    card.appendChild(statusEl);

    const actions = document.createElement('div');
    actions.className = 'ai-preview-actions';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn btn-primary ai-confirm-btn';
    confirmBtn.textContent = 'Confirm Changes';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary ai-cancel-btn';
    cancelBtn.textContent = 'Cancel';

    actions.appendChild(confirmBtn);
    actions.appendChild(cancelBtn);
    card.appendChild(actions);

    activePreviewCard = { card, confirmBtn, cancelBtn, statusEl };

    cancelBtn.addEventListener('click', () => {
      if (card.dataset.resolved === 'true' || inFlight) return;
      dismissPendingPreview('Cancelled — No changes applied');
      appendMessage('assistant', 'Modification cancelled. Your existing floor plan remains unchanged.');
    });

    confirmBtn.addEventListener('click', async () => {
      if (card.dataset.resolved === 'true' || inFlight) return;
      inFlight = true;
      confirmBtn.disabled = true;
      cancelBtn.disabled = true;
      statusEl.textContent = 'Constraint checks: Validating via 2D engine...';
      els.loadingHint.hidden = false;
      els.btnSend.disabled = true;

      try {
        const resp = await fetch('/api/ai/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            currentInput: getCurrentInput(),
            planContext: getPlanContext(),
            modifications: preview.validatedModifications,
          }),
        });
        const data = await resp.json();
        if (!resp.ok || !data?.applied) {
          statusEl.textContent = 'Blocked by constraint checks — Previous plan kept';
          statusEl.className = 'ai-preview-status ai-preview-err';
          card.dataset.resolved = 'true';
          activePreviewCard = null;
          appendMessage('assistant', data?.reason || 'Could not apply modification while keeping all constraints valid. Previous valid plan retained.');
          return;
        }

        applyUpdatedPlan(data.result, data.updatedInput);
        statusEl.textContent = 'Validated & Applied';
        statusEl.className = 'ai-preview-status ai-preview-ok';
        card.dataset.resolved = 'true';
        activePreviewCard = null;
        updateContextBadge();
        const details = Array.isArray(data.summaryLines) && data.summaryLines.length
          ? ` (${data.summaryLines.join('; ')})`
          : '';
        appendMessage(
          'assistant',
          `Confirmed and applied via the 2D engine${details}. Both your 2D floor plan and 3D model have been updated. Use Undo anytime to restore the previous plan.`
        );
        history.push({ role: 'assistant', content: `Applied modification${details}.` });
      } catch {
        statusEl.textContent = 'Application error — Previous plan kept';
        statusEl.className = 'ai-preview-status ai-preview-err';
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
        appendMessage('assistant', 'Could not apply changes right now. Your previous valid plan remains unchanged.');
      } finally {
        inFlight = false;
        els.loadingHint.hidden = true;
        els.btnSend.disabled = false;
        els.btnUndo.disabled = !canUndo();
      }
    });

    return card;
  }

  async function submitMessage(rawText) {
    const message = String(rawText ?? '').trim();
    if (!message || inFlight) return;

    inFlight = true;
    els.btnSend.disabled = true;
    els.input.disabled = true;
    els.loadingHint.hidden = false;

    appendMessage('user', message);
    els.input.value = '';
    els.charCount.textContent = '0 / 1200';

    const ctx = getPlanContext();
    let streamHolder = null;
    try {
      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          history: history.slice(-6),
          planContext: ctx,
          stream: true,
        }),
      });

      const contentType = resp.headers.get('content-type') || '';
      if (contentType.includes('text/event-stream') && resp.body) {
        streamHolder = appendMessage('assistant', '');
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let sseBuf = '';
        let streamedText = '';
        let finalPayload = null;

        const processFrame = (rawFrame) => {
          const lines = rawFrame.split(/\r?\n/);
          let evtName = 'message';
          let dataLines = [];
          for (const line of lines) {
            if (line.startsWith('event:')) evtName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length === 0) return;
          let payload;
          try { payload = JSON.parse(dataLines.join('\n')); } catch { return; }
          if (evtName === 'delta' && typeof payload?.text === 'string') {
            streamedText += payload.text;
            renderSafeFormattedText(streamHolder.bubble, streamedText);
            els.messages.scrollTop = els.messages.scrollHeight;
          } else if (evtName === 'done' || evtName === 'error') {
            finalPayload = payload;
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          let sepIdx;
          while ((sepIdx = sseBuf.indexOf('\n\n')) >= 0) {
            const frame = sseBuf.slice(0, sepIdx);
            sseBuf = sseBuf.slice(sepIdx + 2);
            if (frame.trim()) processFrame(frame);
          }
        }
        if (sseBuf.trim()) processFrame(sseBuf);

        const replyText = finalPayload?.reply || streamedText || 'Our AI assistant is temporarily unavailable. Please try again later.';
        renderSafeFormattedText(streamHolder.bubble, replyText);
        if (finalPayload?.intent === 'modify_floor_plan' && finalPayload?.preview) {
          dismissPendingPreview('Superseded by newer preview');
          streamHolder.row.appendChild(buildPreviewCard(finalPayload.preview));
        }
        els.messages.scrollTop = els.messages.scrollHeight;

        if (finalPayload?.ok !== false) {
          history.push({ role: 'user', content: message });
          history.push({ role: 'assistant', content: replyText });
          if (history.length > 14) history = history.slice(-14);
        }
        return;
      }

      const data = await resp.json().catch(() => null);
      if (!resp.ok && !data?.reply) {
        appendMessage('assistant', 'Our AI assistant is temporarily unavailable. Please try again later.');
        return;
      }

      const replyText = data?.reply || 'Our AI assistant is temporarily unavailable. Please try again later.';
      const preview = data?.intent === 'modify_floor_plan' && data?.preview ? data.preview : null;
      appendMessage('assistant', replyText, preview);

      history.push({ role: 'user', content: message });
      history.push({ role: 'assistant', content: replyText });
      if (history.length > 14) history = history.slice(-14);
    } catch {
      if (streamHolder) {
        renderSafeFormattedText(streamHolder.bubble, 'Our AI assistant is temporarily unavailable. Please try again later.');
      } else {
        appendMessage('assistant', 'Our AI assistant is temporarily unavailable. Please try again later.');
      }
    } finally {
      inFlight = false;
      els.btnSend.disabled = false;
      els.input.disabled = false;
      els.loadingHint.hidden = true;
      els.input.focus();
    }
  }

  // Render quick suggested prompt pills (§11)
  for (const label of SUGGESTED_PROMPTS) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'ai-chip-btn';
    pill.textContent = label;
    pill.addEventListener('click', () => {
      if (!inFlight) submitMessage(label);
    });
    els.suggestions.appendChild(pill);
  }

  // Drawer open/close
  function setDrawerOpen(open) {
    drawer.hidden = !open;
    openBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      updateContextBadge();
      renderWelcome();
      setTimeout(() => els.input.focus(), 40);
    }
  }

  openBtn.addEventListener('click', () => setDrawerOpen(drawer.hidden));
  els.btnClose.addEventListener('click', () => setDrawerOpen(false));

  els.btnClear.addEventListener('click', () => {
    if (inFlight) return;
    history = [];
    activePreviewCard = null;
    els.messages.innerHTML = '';
    renderWelcome();
  });

  els.btnUndo.addEventListener('click', () => {
    if (inFlight || !canUndo()) return;
    const restored = undoLastPlan();
    if (restored) {
      dismissPendingPreview('Cleared on Undo');
      updateContextBadge();
      appendMessage('assistant', 'Restored your previous valid floor plan.');
    }
  });

  els.btnAdmin.addEventListener('click', () => {
    els.adminPanel.hidden = !els.adminPanel.hidden;
    if (!els.adminPanel.hidden) els.adminToken.focus();
  });

  els.btnAdminCheck.addEventListener('click', async () => {
    const tok = els.adminToken.value.trim();
    els.adminToken.value = ''; // Never keep token in DOM
    if (!tok) {
      els.adminOut.textContent = 'Enter your administrator token to check key connectivity.';
      return;
    }
    els.adminOut.textContent = 'Testing provider connectivity securely...';
    try {
      const resp = await fetch('/api/ai/admin/status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-token': tok,
        },
        body: '{}',
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok) {
        els.adminOut.textContent = data?.message || 'Administrator authorization failed.';
        return;
      }
      els.adminOut.textContent = `Gemini: ${data.statuses.gemini} · Groq: ${data.statuses.groq}`;
    } catch {
      els.adminOut.textContent = 'Could not reach backend status endpoint.';
    }
  });

  els.input.addEventListener('input', () => {
    els.charCount.textContent = `${els.input.value.length} / 1200`;
  });

  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      els.form.requestSubmit();
    }
  });

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitMessage(els.input.value);
  });

  updateContextBadge();
  renderWelcome();

  return {
    notifyContextUpdated(planVersion) {
      if (planVersion !== lastVersion) {
        lastVersion = planVersion;
        dismissPendingPreview('Plan regenerated — previous preview cleared');
      }
      updateContextBadge();
    },
  };
}
