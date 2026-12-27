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
  'Material list with quantities and cost',
  'Labour cost',
  'Stage-wise cost',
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
          <h2>House assistant</h2>
          <p id="aiPlanContextBadge" class="ai-ctx-badge"></p>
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
        `${ctx.input.plotWidth} × ${ctx.input.plotLength} ${ctx.input.unit}, ` +
        `${ctx.input.facing} facing, ${ctx.input.floors}, ${ctx.input.bhk} BHK`;
    } else {
      els.ctxBadge.textContent = 'No plan drawn yet';
    }
    els.btnUndo.disabled = !canUndo();
  }

  function renderWelcome() {
    if (els.messages.children.length > 0) return;
    appendMessage('assistant',
      'Namaste! I can work out the cost of the house you have drawn: full estimate, material quantities, labour, and stage-wise or floor-wise split. Add your city for local rates, for example "cost in Hyderabad, premium finish".\n\nI can also check the Vastu, change room sizes, or answer any question about building your house.'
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

  function appendInlineFormatted(parent, text) {
    const tokens = String(text ?? '').split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
    for (const tok of tokens) {
      if (!tok) continue;
      if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
        const code = document.createElement('code');
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      } else if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        const strong = document.createElement('strong');
        strong.textContent = tok.slice(2, -2);
        parent.appendChild(strong);
      } else {
        parent.appendChild(document.createTextNode(tok));
      }
    }
  }

  function renderSafeFormattedText(el, text) {
    el.innerHTML = '';
    const src = String(text ?? '');
    const blocks = src.split(/(```[\s\S]*?```)/g);
    for (const block of blocks) {
      if (!block) continue;
      if (block.startsWith('```') && block.endsWith('```') && block.length >= 6) {
        const inner = block.slice(3, -3).replace(/^[a-zA-Z0-9_+-]*\r?\n/, '');
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = inner.replace(/\r?\n$/, '');
        pre.appendChild(code);
        el.appendChild(pre);
        continue;
      }
      renderTextBlock(el, block.split(/\r?\n/));
    }
  }

  const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line || '');
  const isTableRule = (line) => /^\s*\|[\s:|-]+\|\s*$/.test(line || '') && line.includes('-');
  const cellsOf = (line) => line.trim().slice(1, -1).split('|').map((c) => c.trim());

  function renderTable(el, lines) {
    const rule = cellsOf(lines[1]);
    const wrap = document.createElement('div');
    wrap.className = 'ai-table-wrap';
    const tbl = document.createElement('table');
    lines.forEach((line, i) => {
      if (i === 1) return;
      const tr = document.createElement('tr');
      cellsOf(line).forEach((text, c) => {
        const cell = document.createElement(i === 0 ? 'th' : 'td');
        if (/-:$/.test(rule[c] || '')) cell.className = 'num';
        appendInlineFormatted(cell, text);
        tr.appendChild(cell);
      });
      tbl.appendChild(tr);
    });
    wrap.appendChild(tbl);
    el.appendChild(wrap);
  }

  /** Paragraphs, headings, lists and tables, built with text nodes only. */
  function renderTextBlock(el, lines) {
    let list = null;
    let para = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const bullet = line.match(/^\s*[-*•]\s+(.+)$/);
      const numbered = line.match(/^\s*(\d+)[.)]\s+(.+)$/);
      if (bullet || numbered) {
        const tag = bullet ? 'UL' : 'OL';
        if (list?.tagName !== tag) {
          list = document.createElement(tag);
          if (numbered) list.start = Number(numbered[1]);
          el.appendChild(list);
        }
        const li = document.createElement('li');
        appendInlineFormatted(li, bullet ? bullet[1] : numbered[2]);
        list.appendChild(li);
        para = null;
        continue;
      }
      if (!line.trim()) {
        // A blank line between numbered points does not restart the list.
        const next = lines.slice(i + 1).find((l) => l.trim()) || '';
        if (!(list?.tagName === 'OL' && /^\s*\d+[.)]\s+/.test(next))) list = null;
        para = null;
        continue;
      }
      list = null;
      if (isTableRow(line) && isTableRule(lines[i + 1])) {
        let end = i + 2;
        while (isTableRow(lines[end])) end += 1;
        renderTable(el, lines.slice(i, end));
        i = end - 1;
        para = null;
        continue;
      }
      const heading = line.match(/^\s{0,3}#{1,4}\s+(.+)$/);
      if (heading) {
        const h = document.createElement('p');
        h.className = 'ai-msg-heading';
        appendInlineFormatted(h, heading[1].replace(/\*\*/g, ''));
        el.appendChild(h);
        para = null;
        continue;
      }
      if (para) para.appendChild(document.createElement('br'));
      else {
        para = document.createElement('p');
        el.appendChild(para);
      }
      appendInlineFormatted(para, line);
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
      const cancelMsg = 'Modification cancelled. Your existing floor plan remains unchanged.';
      appendMessage('assistant', cancelMsg);
      history.push({ role: 'user', content: 'Cancel' });
      history.push({ role: 'assistant', content: `[Cancelled — No floor-plan edit applied] ${cancelMsg}` });
      if (history.length > 16) history = history.slice(-16);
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
          const failReason = data?.reason || 'Could not apply modification while keeping all constraints valid. Previous valid plan retained.';
          statusEl.textContent = 'Blocked by constraint checks — Previous plan kept';
          statusEl.className = 'ai-preview-status ai-preview-err';
          card.dataset.resolved = 'true';
          activePreviewCard = null;
          appendMessage('assistant', failReason);
          history.push({ role: 'user', content: 'Confirm Changes' });
          history.push({ role: 'assistant', content: `[Apply blocked — Previous plan kept] ${failReason}` });
          if (history.length > 16) history = history.slice(-16);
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
        history.push({ role: 'assistant', content: `[Applied via 2D engine]${details}` });
        if (history.length > 16) history = history.slice(-16);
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

    if (activePreviewCard && activePreviewCard.card?.dataset?.resolved !== 'true') {
      if (/^(?:confirm|yes|ok(?:ay)?\s*confirm|apply(?:\s+changes?)?|go\s*ahead|proceed)[!.\s]*$/i.test(message)) {
        appendMessage('user', message);
        els.input.value = '';
        els.charCount.textContent = '0 / 1200';
        activePreviewCard.confirmBtn.click();
        return;
      }
      if (/^(?:cancel|no|abort|stop|never\s*mind)[!.\s]*$/i.test(message)) {
        appendMessage('user', message);
        els.input.value = '';
        els.charCount.textContent = '0 / 1200';
        activePreviewCard.cancelBtn.click();
        return;
      }
    } else if (/^(?:confirm(?:\s+changes?)?|apply(?:\s+changes?)?)[!.\s]*$/i.test(message)) {
      appendMessage('user', message);
      els.input.value = '';
      els.charCount.textContent = '0 / 1200';
      appendMessage('assistant', 'There is no pending floor-plan change to confirm right now.');
      return;
    }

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
          history: history.slice(-8),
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
          const histEntry = finalPayload?.intent === 'modify_floor_plan' && finalPayload?.preview
            ? `[Preview pending user confirmation: ${(finalPayload.preview.requestedChanges || []).join('; ')}] ${replyText}`
            : finalPayload?.intent === 'reject_constraint'
              ? `[No floor-plan edit applied] ${replyText}`
              : replyText;
          history.push({ role: 'user', content: message });
          history.push({ role: 'assistant', content: histEntry });
          if (history.length > 16) history = history.slice(-16);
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

      const histEntry = preview
        ? `[Preview pending user confirmation: ${(preview.requestedChanges || []).join('; ')}] ${replyText}`
        : data?.intent === 'reject_constraint'
          ? `[No floor-plan edit applied] ${replyText}`
          : replyText;
      history.push({ role: 'user', content: message });
      history.push({ role: 'assistant', content: histEntry });
      if (history.length > 16) history = history.slice(-16);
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
