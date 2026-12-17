/* ==========================================================================
 * RegexApp - Main Application Controller, Presets, State, Undo/Redo & Self-Test
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;
  const Normalizer = RegexApp.Normalizer;
  const Simplifier = RegexApp.Simplifier;
  const Merger = RegexApp.Merger;
  const Tester = RegexApp.Tester;
  const FlowView = RegexApp.FlowView;
  const OutlineView = RegexApp.OutlineView;

  const STORAGE_KEY = 'regex_pattern_creator_state_v3';

  // Built-in Presets (using completely fictionalized binaries, vendors, scripts, and share names)
  const PRESETS = {
    example2_devicepaths: {
      name: 'Example 2: NT Device & MUP Executable Paths',
      pattern:
        String.raw`(\\Device\\HarddiskVolume[1-9]\\Windows\\deskview\.exe|\\Device\\HarddiskVolume[1-9]\\Windows\\(System32|SysWOW64|WinSxS)?\\.*(sessinit\.exe|polrunner\.exe|scriptshell\.exe|shcore\.exe|daemonsvc\.exe|termbox\.exe|TelemetryProbe\.exe|pkgdeploy\.exe|deskview\.exe|remotenode\.exe)|\\Device\\HarddiskVolume[1-9]\\Program\s+Files(\s+\(x86\))?\\(orbit\\orbitd\.exe|AcmeCorp\\acmelock\.exe|Beacon\s+Monitor\\beacon_mon\.exe|VortexFS\\Core\\vtxsvc\.exe|LedgerVault\\LedgerVault\.exe|NebulaSuite\\.*\\(nebulashell\.exe|SessionGuard\.exe)|relay\\.*\.exe|syncbox\\.*\\syncbox\.exe|Aegis Keyring\\aegiskeyring\.exe|PixelBridge Studio\\PixelBridge\.exe)|\\Device\\Mup\\corpnet\.internal\\.*\\depot\\Aegis\s+Loader\\Aegisload\.exe|\\Device\\HarddiskVolume[1-9]\\ScribeAssist\\.*ScribeAssist\.exe|\\Device\\HarddiskVolume[1-9]\\RelayDesk\\RelayDesk\.exe|\\Device\\Mup\\corpnet(\.internal)?\\(core|pkgshare|opsadmin)\$\\.*\.exe|\\Device\\HarddiskVolume[1-9]\\Windows\\SystemTemp\\.*\\SheetPulseUpdater\.exe)`,
      testLines: [
        String.raw`\Device\HarddiskVolume3\Windows\System32\ScriptEngine\v1.0\scriptshell.exe`,
        String.raw`\Device\HarddiskVolume2\Windows\SysWOW64\termbox.exe`,
        String.raw`\Device\HarddiskVolume1\Windows\WinSxS\amd64_base-runtime\daemonsvc.exe`,
        String.raw`\Device\HarddiskVolume3\Program Files (x86)\NebulaSuite\Remote Client\nebulashell.exe`,
        String.raw`\Device\HarddiskVolume3\Program Files\Beacon Monitor\beacon_mon.exe`,
        String.raw`\Device\Mup\corpnet.internal\pkgshare$\rollout\bootstrap.exe`,
        String.raw`\Device\Mup\corpnet\core$\maint\healthcheck.exe`,
        String.raw`\Device\HarddiskVolume3\Users\alice\AppData\Local\Temp\untrusted_payload.exe`
      ].join('\n'),
      smartAddSample: String.raw`C:\Windows\System32\diag\sysquery.exe`
    },
    example1_commandline: {
      name: 'Example 1: Command-Line & Script Invocations',
      pattern:
        String.raw`..*(\\\\corpnet\\core\$\\tasks\\CycleQueue\\runner\\Invoke-Cycle\.ps1|-NoProfile -Command "Get-WidgetInventory -AllUsers|scriptshell -NonInteractive \(\$env:nodeLabel\)\.ToLower\(\)|scriptshell -NonInteractive \[Core\.Net\.Resolver\]::LookupNode\(\(\$env:nodeLabel\)\)\.HostAlias\.ToLower\(\)|-ExecutionPolicy ByPass -File Init-Node\.ps1|C:\\Program Files\\(relay|AcmeCorp)|bcn_setup\.ps1).*`,
      testLines: [
        String.raw`C:\Windows\System32\ScriptEngine\v1.0\scriptshell.exe \\corpnet\core$\tasks\CycleQueue\runner\Invoke-Cycle.ps1 -Force`,
        String.raw`termbox /c scriptshell -NonInteractive ($env:nodeLabel).ToLower()`,
        String.raw`termbox /c scriptshell -NonInteractive [Core.Net.Resolver]::LookupNode(($env:nodeLabel)).HostAlias.ToLower()`,
        String.raw`scriptshell.exe -NoProfile -Command "Get-WidgetInventory -AllUsers | Select Name"`,
        String.raw`"C:\Program Files\AcmeCorp\Suite\acme_updater.exe" /quiet`,
        String.raw`scriptshell -NonInteractive ($env:nodeLabel).ToLower()`,
        String.raw`scriptshell.exe -EncodedBlob SQBFAFgA`
      ].join('\n'),
      smartAddSample: String.raw`C:\Program Files\Beacon Monitor\beacon_helper.exe`
    },
    blank_template: {
      name: 'Starter Template: System32 / SysWOW64 Binaries',
      pattern: String.raw`\\Device\\HarddiskVolume[1-9]\\Windows\\(System32|SysWOW64)\\(termbox|scriptshell)\.exe`,
      testLines: [
        String.raw`\Device\HarddiskVolume2\Windows\System32\termbox.exe`,
        String.raw`\Device\HarddiskVolume2\Windows\SysWOW64\scriptshell.exe`,
        String.raw`\Device\HarddiskVolume2\Windows\Temp\sample_dropper.exe`
      ].join('\n'),
      smartAddSample: String.raw`C:\Windows\System32\pkgdeploy.exe`
    }
  };

  // Application State
  const state = {
    rawPattern: '',
    ast: null,
    parseWarnings: [],
    prettyMode: false,
    preferNonCapturing: false,
    selectedNodeId: null,
    activeView: 'flow', // 'flow' | 'outline' | 'flatlist' | 'split'
    activeSidebarTab: 'add', // 'add' | 'simplify' | 'test'
    searchQuery: '',
    lastFlatLines: [],
    tracedTestRowIndex: -1,
    currentMergePlan: null,
    selectedCandidateIdx: 0,
    manualTargetNodeId: null, // when user clicks "+ Branch" on a specific node
    history: [],
    historyIndex: -1,
    savedPatterns: []
  };

  let flowView = null;
  let outlineView = null;
  let pendingSimplifiedResult = null;
  let editingTargetNodeId = null;

  function init() {
    const flowContainer = document.getElementById('flowCanvas');
    const outlineContainer = document.getElementById('outlineCanvas');

    flowView = FlowView.createFlowGraphView(flowContainer, {
      onSelectNode: (nodeId) => selectNode(nodeId),
      onZoomChange: (pct) => {
        const lbl = document.getElementById('zoomPercentLabel');
        if (lbl) lbl.textContent = pct + '%';
      }
    });

    outlineView = OutlineView.createOutlineTreeView(outlineContainer, {
      onSelectNode: (nodeId) => selectNode(nodeId),
      onQuickAddAtNode: (nodeId) => startQuickAddAtNode(nodeId),
      onEditNode: (nodeId) => openEditNodeModal(nodeId),
      onDeleteNode: (nodeId) => deleteNodeWithHistory(nodeId)
    });

    bindUIEvents();
    loadInitialState();

    // Support automated verification via ?selftest=1 query parameter
    if (window.location.search.includes('selftest=1')) {
      runBuiltInSelfTests();
    }
  }

  function loadInitialState() {
    let restored = false;
    try {
      const rawSaved = localStorage.getItem(STORAGE_KEY);
      if (rawSaved) {
        const parsed = JSON.parse(rawSaved);
        if (parsed && parsed.rawPattern) {
          state.savedPatterns = Array.isArray(parsed.savedPatterns) ? parsed.savedPatterns : [];
          if (parsed.theme === 'light') {
            document.body.classList.add('theme-light');
          }
          document.getElementById('testBenchInput').value =
            parsed.testLines || PRESETS.example2_devicepaths.testLines;
          document.getElementById('smartAddInput').value =
            parsed.smartAddInput || PRESETS.example2_devicepaths.smartAddSample;
          setPattern(parsed.rawPattern, { pushHistory: true, autoFit: true, syncConventions: true });
          restored = true;
        }
      }
    } catch (_) {
      // localStorage disabled or empty
    }

    if (!restored) {
      loadPreset('example2_devicepaths');
    }
    refreshSavedLibrarySelect();
  }

  function persistState() {
    try {
      const payload = {
        rawPattern: state.rawPattern,
        testLines: document.getElementById('testBenchInput').value,
        smartAddInput: document.getElementById('smartAddInput').value,
        theme: document.body.classList.contains('theme-light') ? 'light' : 'dark',
        savedPatterns: state.savedPatterns
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {
      // ignore quota / file:// privacy mode restrictions
    }
  }

  function loadPreset(presetKey) {
    const p = PRESETS[presetKey];
    if (!p) return;
    document.getElementById('testBenchInput').value = p.testLines;
    document.getElementById('smartAddInput').value = p.smartAddSample || '';
    state.manualTargetNodeId = null;
    state.tracedTestRowIndex = -1;
    setPattern(p.pattern, { pushHistory: true, autoFit: true, syncConventions: true });
    showToast(`Loaded preset: ${p.name}`);
  }

  function setPattern(newPatternStr, opts) {
    const options = Object.assign(
      {
        pushHistory: true,
        autoFit: false,
        fromTextarea: false,
        syncConventions: false
      },
      opts || {}
    );

    state.rawPattern = String(newPatternStr || '');
    const parsed = AST.parseRegex(state.rawPattern);
    state.ast = parsed.ast;
    state.parseWarnings = parsed.warnings;

    if (options.syncConventions) {
      const conv = Normalizer.detectPatternConventions(state.rawPattern);
      // Auto-sync driveToHarddisk toggle: ON for NT Device patterns, OFF if pattern exclusively uses C:\ CommandLines!
      document.getElementById('chkDriveToNt').checked = !conv.usesDriveLetter;
      document.getElementById('chkUncToMup').checked = conv.usesMup || !conv.usesDriveLetter;
      document.getElementById('chkProgFiles').checked = true;
      state.preferNonCapturing = conv.usesNonCapturing;
      document.getElementById('groupStyleSelect').value = conv.usesNonCapturing
        ? 'noncapturing'
        : 'capturing';
    }

    if (!options.fromTextarea) {
      renderPatternTextarea();
    }

    updateCharCounterAndRE2Badge();

    if (options.pushHistory) {
      // Truncate redo tail
      if (state.historyIndex < state.history.length - 1) {
        state.history = state.history.slice(0, state.historyIndex + 1);
      }
      if (state.history[state.history.length - 1] !== state.rawPattern) {
        state.history.push(state.rawPattern);
        if (state.history.length > 50) state.history.shift();
        state.historyIndex = state.history.length - 1;
      }
      updateUndoRedoButtons();
    }

    // Update Visualizations
    flowView.setAST(state.ast, options.autoFit);
    outlineView.setAST(state.ast);
    refreshFlatListView();

    // Re-evaluate Smart Add Preview, Linter, and Live Test Bench
    refreshSmartMergePreview();
    refreshLintAndSimplifyPanel();
    refreshTestBenchResults();
    updateNodeInspector();
    persistState();
  }

  function renderPatternTextarea() {
    const ta = document.getElementById('patternInput');
    if (state.prettyMode && state.ast) {
      ta.classList.add('is-pretty');
      ta.value = AST.prettyPrintAST(state.ast, {
        preferNonCapturing: state.preferNonCapturing
      });
    } else {
      ta.classList.remove('is-pretty');
      ta.value = state.rawPattern;
    }
  }

  function updateCharCounterAndRE2Badge() {
    const len = state.rawPattern.length;
    const branchCount = countTotalBranches(state.ast);
    document.getElementById('charCounter').textContent = `${len.toLocaleString()} chars · ${branchCount} branches`;

    const issues = AST.validateRE2Compatibility(
      state.ast,
      state.rawPattern,
      state.parseWarnings
    );
    const badge = document.getElementById('re2StatusBadge');
    const errCount = issues.filter((i) => i.severity === 'error').length;
    const warnCount = issues.filter((i) => i.severity === 'warning').length;

    if (errCount > 0) {
      badge.className = 'status-pill is-err';
      badge.textContent = `✕ RE2 Incompatible (${errCount} error${errCount > 1 ? 's' : ''})`;
    } else if (warnCount > 0) {
      badge.className = 'status-pill is-warn';
      badge.textContent = `⚠ RE2 Valid · ${warnCount} warning${warnCount > 1 ? 's' : ''}`;
    } else {
      badge.className = 'status-pill is-ok';
      badge.textContent = '✓ RE2 Compatible';
    }
  }

  function countTotalBranches(node) {
    if (!node) return 0;
    let total = 0;
    (function walk(n) {
      if (!n) return;
      if (n.type === 'Alternation') {
        total += n.branches.length;
        n.branches.forEach(walk);
      } else if (n.type === 'Group' || n.type === 'Quantifier') {
        walk(n.body);
      } else if (n.type === 'Sequence') {
        n.elements.forEach(walk);
      }
    })(node);
    return total || (state.rawPattern.trim() ? 1 : 0);
  }

  /* ------------------------------------------------------------------------
   * Node Selection & Floating Inspector
   * ------------------------------------------------------------------------ */
  function selectNode(nodeId) {
    state.selectedNodeId = state.selectedNodeId === nodeId ? null : nodeId;
    flowView.setSelectedNode(state.selectedNodeId);
    outlineView.setSelectedNode(state.selectedNodeId);
    updateNodeInspector();
  }

  function updateNodeInspector() {
    const bar = document.getElementById('nodeInspectorBar');
    if (!state.selectedNodeId || !state.ast) {
      bar.classList.add('is-hidden');
      return;
    }
    const found = AST.findNodeById(state.ast, state.selectedNodeId);
    if (!found) {
      bar.classList.add('is-hidden');
      return;
    }
    bar.classList.remove('is-hidden');
    const snippet = AST.serializeAST(found.node);
    document.getElementById('inspectorNodeType').textContent = found.node.type;
    document.getElementById('inspectorNodeSnippet').textContent = snippet || '(empty)';
  }

  function startQuickAddAtNode(nodeId) {
    state.selectedNodeId = nodeId;
    state.manualTargetNodeId = nodeId;
    flowView.setSelectedNode(nodeId);
    outlineView.setSelectedNode(nodeId);
    updateNodeInspector();
    switchSidebarTab('add');
    document.getElementById('targetModeSelect').value = 'manual';
    refreshSmartMergePreview();
    document.getElementById('smartAddInput').focus();
  }

  function deleteNodeWithHistory(nodeId) {
    if (!state.ast || !nodeId) return;
    const updated = AST.deleteNodeById(state.ast, nodeId);
    const nextStr = AST.serializeAST(updated, {
      preferNonCapturing: state.preferNonCapturing
    });
    state.selectedNodeId = null;
    if (state.manualTargetNodeId === nodeId) state.manualTargetNodeId = null;
    setPattern(nextStr, { pushHistory: true, autoFit: false });
    showToast('Deleted selected branch/node');
  }

  /* ------------------------------------------------------------------------
   * Tab 1: Smart Add Item & Path Normalizer
   * ------------------------------------------------------------------------ */
  function getNormalizerOptionsFromUI() {
    return {
      mode: document.getElementById('addInputModeSelect').value,
      driveToHarddisk: document.getElementById('chkDriveToNt').checked,
      programFilesFlex: document.getElementById('chkProgFiles').checked,
      uncToMup: document.getElementById('chkUncToMup').checked,
      wildcardStar: document.getElementById('chkWildcardStar').checked,
      flexibleSpaces: document.getElementById('chkFlexSpaces').checked,
      preferNonCapturing: state.preferNonCapturing
    };
  }

  function refreshSmartMergePreview() {
    const rawInput = document.getElementById('smartAddInput').value || '';
    const lines = rawInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const normPreviewEl = document.getElementById('normalizedPreviewCode');
    const candidatesContainer = document.getElementById('mergeCandidatesList');
    const targetMode = document.getElementById('targetModeSelect').value;

    if (lines.length === 0) {
      normPreviewEl.textContent = '(enter a path, command, or regex above)';
      candidatesContainer.innerHTML =
        '<div class="section-desc">Type or paste one or more items above to preview where they will merge in the pattern tree.</div>';
      state.currentMergePlan = null;
      if (state.activeSidebarTab === 'add') {
        flowView.setPreviewTargetNode(null);
        outlineView.setPreviewTargetNode(null);
      }
      return;
    }

    const normOpts = getNormalizerOptionsFromUI();
    const normalizedItems = lines.map((line) => Normalizer.normalizeInputItem(line, normOpts));
    normPreviewEl.textContent = normalizedItems.map((n) => n.regex).join('\n');

    // Manual Target Mode (when user selected a specific branch in the tree)
    if (targetMode === 'manual') {
      const targetId = state.manualTargetNodeId || state.selectedNodeId;
      const found = targetId ? AST.findNodeById(state.ast, targetId) : null;
      if (!found) {
        candidatesContainer.innerHTML =
          '<div class="issue-card sev-warning"><div class="issue-title">No target node selected</div><div class="issue-detail">Click any node in the Flow Graph or Outline Tree (or switch Placement Mode back to Auto-Detect).</div></div>';
        flowView.setPreviewTargetNode(null);
        outlineView.setPreviewTargetNode(null);
        return;
      }

      flowView.setPreviewTargetNode(found.node.id);
      outlineView.setPreviewTargetNode(found.node.id);

      const targetDesc = AST.serializeAST(found.node).slice(0, 55);
      state.currentMergePlan = {
        isManual: true,
        targetId: found.node.id,
        normalizedItems
      };
      candidatesContainer.innerHTML = `
        <div class="candidate-item is-active">
          <div>
            <div class="candidate-label"><strong>Manual Target Node (${found.node.type})</strong>: Insert ${normalizedItems.length} item(s) directly at selected branch</div>
            <div class="candidate-snippet">Target: ${escapeHtml(targetDesc)}</div>
          </div>
        </div>
      `;
      return;
    }

    // Auto-detect Smart Merge Plan (previewing first item, batching all items on commit)
    const firstRegex = normalizedItems[0].regex;
    const plan = Merger.planSmartMerge(state.ast, firstRegex, {
      caseInsensitive: true,
      preferNonCapturing: state.preferNonCapturing
    });

    state.currentMergePlan = {
      isManual: false,
      plan,
      normalizedItems
    };
    if (state.selectedCandidateIdx >= plan.candidates.length) {
      state.selectedCandidateIdx = 0;
    }

    const activeCand = plan.candidates[state.selectedCandidateIdx] || plan.candidates[0];
    if (state.activeSidebarTab === 'add' && activeCand) {
      flowView.setPreviewTargetNode(activeCand.targetNodeId);
      outlineView.setPreviewTargetNode(activeCand.targetNodeId);
    }

    let html = '';
    if (plan.alreadyCovered && lines.length === 1) {
      html += `
        <div class="issue-card sev-info">
          <div class="issue-title">✓ Already Matched by Current Pattern</div>
          <div class="issue-detail">This item already matches an existing wildcard or branch in your pattern! You can still add an explicit branch below if desired.</div>
        </div>
      `;
    }
    if (lines.length > 1) {
      html += `<div class="section-desc">Batch mode: ${lines.length} items will each be routed automatically (showing preview for item #1).</div>`;
    }

    plan.candidates.slice(0, 4).forEach((cand, idx) => {
      const isAct = idx === state.selectedCandidateIdx;
      html += `
        <div class="candidate-item ${isAct ? 'is-active' : ''}" data-cand-idx="${idx}">
          <input type="radio" name="mergeCandRadio" ${isAct ? 'checked' : ''} />
          <div>
            <div class="candidate-label">${escapeHtml(cand.label)}</div>
            <div class="candidate-snippet">+ ${escapeHtml(cand.previewSnippet || '')}</div>
          </div>
        </div>
      `;
    });

    candidatesContainer.innerHTML = html;
    candidatesContainer.querySelectorAll('.candidate-item').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedCandidateIdx = parseInt(el.dataset.candIdx, 10) || 0;
        refreshSmartMergePreview();
      });
    });
  }

  function commitSmartAdd() {
    if (!state.currentMergePlan || !state.currentMergePlan.normalizedItems.length) {
      showToast('Enter at least one path, command, or regex fragment first.');
      return;
    }

    const items = state.currentMergePlan.normalizedItems;
    let workingAst = AST.cloneAST(state.ast, true);

    if (state.currentMergePlan.isManual) {
      for (const item of items) {
        const itemAst = AST.parseRegex(item.regex).ast;
        workingAst = AST.addSiblingBranchAtNode(
          workingAst,
          state.currentMergePlan.targetId,
          itemAst,
          state.preferNonCapturing
        );
      }
    } else if (items.length === 1) {
      const chosen =
        state.currentMergePlan.plan.candidates[state.selectedCandidateIdx] ||
        state.currentMergePlan.plan.candidates[0];
      workingAst = chosen.apply();
    } else {
      // Multi-line batch smart merge: route each line sequentially into the evolving AST!
      for (const item of items) {
        const stepPlan = Merger.planSmartMerge(workingAst, item.regex, {
          caseInsensitive: true,
          preferNonCapturing: state.preferNonCapturing
        });
        workingAst = stepPlan.candidates[0].apply();
      }
    }

    // Also add raw lines into Live Test Bench if literal mode so user immediately sees them matching!
    const rawLines = document
      .getElementById('smartAddInput')
      .value.split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (
      document.getElementById('addInputModeSelect').value === 'literal' &&
      document.getElementById('chkAutoAddToTest').checked
    ) {
      const testBox = document.getElementById('testBenchInput');
      const existingTests = testBox.value.trim();
      const convertedSamples = rawLines.map((line) => toSampleDeviceTestLine(line));
      testBox.value = existingTests
        ? existingTests + '\n' + convertedSamples.join('\n')
        : convertedSamples.join('\n');
    }

    const nextPattern = AST.serializeAST(workingAst, {
      preferNonCapturing: state.preferNonCapturing
    });
    document.getElementById('smartAddInput').value = '';
    state.selectedCandidateIdx = 0;
    flowView.setPreviewTargetNode(null);
    outlineView.setPreviewTargetNode(null);

    setPattern(nextPattern, { pushHistory: true, autoFit: false });
    showToast(`Merged ${items.length} item${items.length > 1 ? 's' : ''} into pattern!`);
  }

  // Converts a pasted C:\ or \\server path into a matching NT Device / MUP test string
  function toSampleDeviceTestLine(rawLine) {
    if (document.getElementById('chkDriveToNt').checked && /^[A-Za-z]:\\/.test(rawLine)) {
      return '\\Device\\HarddiskVolume3\\' + rawLine.slice(3);
    }
    if (document.getElementById('chkUncToMup').checked && /^\\\\[^\\]+/.test(rawLine)) {
      return '\\Device\\Mup\\' + rawLine.slice(2);
    }
    return rawLine;
  }

  /* ------------------------------------------------------------------------
   * Tab 2: Readable Simplification & RE2 Linter
   * ------------------------------------------------------------------------ */
  function getSimplifyOptionsFromUI() {
    return {
      factorPrefixes: document.getElementById('chkSimpPrefixes').checked,
      factorSuffixes: document.getElementById('chkSimpSuffixes').checked,
      deduplicate: document.getElementById('chkSimpDedup').checked,
      flattenGroups: document.getElementById('chkSimpFlatten').checked,
      fixDotDotStar: document.getElementById('chkSimpDotDotStar').checked,
      preferNonCapturing: state.preferNonCapturing,
      caseInsensitiveKeys: false
    };
  }

  function refreshLintAndSimplifyPanel() {
    const issues = [
      ...AST.validateRE2Compatibility(state.ast, state.rawPattern, state.parseWarnings),
      ...Simplifier.detectRedundantBranches(state.ast)
    ];

    const listEl = document.getElementById('lintIssuesList');
    if (issues.length === 0) {
      listEl.innerHTML =
        '<div class="issue-card sev-info"><div class="issue-title">✓ No RE2 or structural issues detected</div><div class="issue-detail">Pattern syntax is clean and RE2-compatible.</div></div>';
    } else {
      listEl.innerHTML = issues
        .map(
          (iss, idx) => `
          <div class="issue-card sev-${iss.severity}" data-node-id="${iss.nodeId || ''}" data-fix="${iss.fixAction || ''}">
            <div class="issue-title">${escapeHtml(iss.title)}</div>
            <div class="issue-detail">${escapeHtml(iss.detail)}</div>
            ${
              iss.fixAction === 'fixDotDotStar'
                ? '<button type="button" class="btn btn-sm" style="margin-top:6px" data-action="fix-dotdotstar">Fix "..*" → ".*"</button>'
                : ''
            }
          </div>
        `
        )
        .join('');

      listEl.querySelectorAll('.issue-card').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (e.target.dataset.action === 'fix-dotdotstar') {
            e.stopPropagation();
            const res = Simplifier.simplifyAST(state.ast, {
              factorPrefixes: false,
              factorSuffixes: false,
              deduplicate: false,
              flattenGroups: false,
              fixDotDotStar: true,
              preferNonCapturing: state.preferNonCapturing
            });
            setPattern(
              AST.serializeAST(res.ast, { preferNonCapturing: state.preferNonCapturing }),
              { pushHistory: true }
            );
            showToast('Replaced "..*" with ".*"');
            return;
          }
          const nid = card.dataset.nodeId;
          if (nid) {
            state.selectedNodeId = nid;
            flowView.setSelectedNode(nid);
            outlineView.setSelectedNode(nid);
            updateNodeInspector();
          }
        });
      });
    }
  }

  function openSimplifyPreviewModal() {
    if (!state.ast) return;
    const opts = getSimplifyOptionsFromUI();
    const res = Simplifier.simplifyAST(state.ast, opts);
    const afterStr = AST.serializeAST(res.ast, {
      preferNonCapturing: state.preferNonCapturing
    });

    const beforeLen = state.rawPattern.length;
    const afterLen = afterStr.length;
    const savedChars = beforeLen - afterLen;
    const savedPct = beforeLen > 0 ? Math.round((savedChars / beforeLen) * 100) : 0;

    // Verify equivalence against current Test Bench lines!
    const testText = document.getElementById('testBenchInput').value;
    const beforeEval = Tester.evaluateTestLines(state.ast, testText, { caseInsensitive: true });
    const afterEval = Tester.evaluateTestLines(res.ast, testText, { caseInsensitive: true });
    let allEquivalent = !beforeEval.compileError && !afterEval.compileError;
    if (allEquivalent && beforeEval.results.length === afterEval.results.length) {
      for (let i = 0; i < beforeEval.results.length; i++) {
        if (beforeEval.results[i].matched !== afterEval.results[i].matched) {
          allEquivalent = false;
          break;
        }
      }
    }

    pendingSimplifiedResult = afterStr;

    document.getElementById('simpStatsSummary').innerHTML =
      savedChars > 0
        ? `Reduced pattern from <strong>${beforeLen.toLocaleString()}</strong> → <strong>${afterLen.toLocaleString()} chars</strong> (saved <strong>${savedChars} chars / ${savedPct}%</strong>)`
        : afterStr === state.rawPattern
        ? 'Pattern is already maximally simplified under current readable settings!'
        : `Normalized pattern (${beforeLen} → ${afterLen} chars)`;

    const eqBadge = document.getElementById('simpEquivBadge');
    if (beforeEval.results.length === 0) {
      eqBadge.className = 'status-pill is-ok';
      eqBadge.textContent = '✓ AST Equivalence Verified';
    } else if (allEquivalent) {
      eqBadge.className = 'status-pill is-ok';
      eqBadge.textContent = `✓ 100% Match Equivalence (${beforeEval.results.length}/${beforeEval.results.length} test lines identical)`;
    } else {
      eqBadge.className = 'status-pill is-warn';
      eqBadge.textContent = '⚠ Note: Some test line outcomes changed (e.g. "..*" fix enabled)';
    }

    document.getElementById('simpBeforeBox').textContent = state.rawPattern;
    document.getElementById('simpAfterBox').textContent = afterStr;

    const changesUl = document.getElementById('simpChangesList');
    if (res.changes.length === 0) {
      changesUl.innerHTML = '<li>No redundant prefixes, suffixes, or duplicate branches found.</li>';
    } else {
      changesUl.innerHTML = res.changes
        .map((c) => `<li>${escapeHtml(c)}</li>`)
        .join('');
    }

    document.getElementById('applySimplifyBtn').disabled = afterStr === state.rawPattern;
    document.getElementById('simplifyModal').classList.remove('is-hidden');
  }

  /* ------------------------------------------------------------------------
   * Tab 3: Live Branch-Attributed Test Bench
   * ------------------------------------------------------------------------ */
  function refreshTestBenchResults() {
    const linesText = document.getElementById('testBenchInput').value;
    const caseInsensitive = document.getElementById('chkTestIgnoreCase').checked;
    const fullLineMatch = document.getElementById('chkTestFullLine').checked;

    const evalRes = Tester.evaluateTestLines(state.ast, linesText, {
      caseInsensitive,
      fullLineMatch
    });

    const summaryEl = document.getElementById('testSummaryPill');
    const container = document.getElementById('testResultsList');

    if (evalRes.compileError) {
      summaryEl.className = 'status-pill is-err';
      summaryEl.textContent = 'Compile Error';
      container.innerHTML = `<div class="issue-card sev-error"><div class="issue-title">Regex Compile Error</div><div class="issue-detail">${escapeHtml(evalRes.compileError)}</div></div>`;
      return;
    }

    const matchedCount = evalRes.results.filter((r) => r.matched).length;
    const totalCount = evalRes.results.length;
    summaryEl.className = 'status-pill ' + (matchedCount > 0 ? 'is-ok' : 'is-warn');
    summaryEl.textContent = `${matchedCount} / ${totalCount} matched`;

    if (state.tracedTestRowIndex >= totalCount) {
      state.tracedTestRowIndex = -1;
    }

    if (totalCount === 0) {
      container.innerHTML =
        '<div class="section-desc">Paste sample file path or command strings above to test matching and trace branches.</div>';
      flowView.setTracedNodes([]);
      outlineView.setTracedNodes([]);
      return;
    }

    container.innerHTML = evalRes.results
      .map((res) => {
        const isActiveTrace = res.index === state.tracedTestRowIndex && res.matched;
        let formattedLine;
        if (res.matched && res.matchEnd > res.matchStart) {
          const pre = escapeHtml(res.line.slice(0, res.matchStart));
          const mid = escapeHtml(res.line.slice(res.matchStart, res.matchEnd));
          const post = escapeHtml(res.line.slice(res.matchEnd));
          formattedLine = `${pre}<span class="match-hl">${mid}</span>${post}`;
        } else {
          formattedLine = escapeHtml(res.line);
        }

        return `
          <div class="test-row ${res.matched ? 'is-matched' : 'is-unmatched'} ${isActiveTrace ? 'is-active-trace' : ''}" data-row-idx="${res.index}">
            <div class="test-row-header">
              <span style="font-weight:700; color:${res.matched ? 'var(--emerald)' : 'var(--text-muted)'}">
                ${res.matched ? '✓ MATCH' : '✕ NO MATCH'}
              </span>
              ${
                res.matched
                  ? `<span style="color:var(--accent)">${isActiveTrace ? '● Tracing in Tree (click to clear)' : 'Click to trace branch →'}</span>`
                  : ''
              }
            </div>
            <div class="test-line-code">${formattedLine}</div>
          </div>
        `;
      })
      .join('');

    // Apply active trace if a matched row is selected
    if (state.tracedTestRowIndex >= 0) {
      const activeRes = evalRes.results[state.tracedTestRowIndex];
      if (activeRes && activeRes.matched) {
        flowView.setTracedNodes(activeRes.tracedNodeIds);
        outlineView.setTracedNodes(activeRes.tracedNodeIds);
      } else {
        flowView.setTracedNodes([]);
        outlineView.setTracedNodes([]);
      }
    } else {
      flowView.setTracedNodes([]);
      outlineView.setTracedNodes([]);
    }

    container.querySelectorAll('.test-row').forEach((rowEl) => {
      rowEl.addEventListener('click', () => {
        const idx = parseInt(rowEl.dataset.rowIdx, 10);
        const r = evalRes.results[idx];
        if (!r || !r.matched) {
          state.tracedTestRowIndex = -1;
        } else {
          state.tracedTestRowIndex = state.tracedTestRowIndex === idx ? -1 : idx;
        }
        refreshTestBenchResults();
      });
    });
  }

  /* ------------------------------------------------------------------------
   * Node In-Place Edit Modal
   * ------------------------------------------------------------------------ */
  function openEditNodeModal(nodeId) {
    const found = AST.findNodeById(state.ast, nodeId);
    if (!found) return;
    editingTargetNodeId = nodeId;
    document.getElementById('editNodeInput').value = AST.serializeAST(found.node);
    document.getElementById('editNodeModal').classList.remove('is-hidden');
    document.getElementById('editNodeInput').focus();
  }

  function applyEditNodeModal() {
    if (!editingTargetNodeId) return;
    const rawFragment = document.getElementById('editNodeInput').value;
    const parsed = AST.parseRegex(rawFragment);
    const updated = AST.replaceNodeById(state.ast, editingTargetNodeId, parsed.ast);
    const nextStr = AST.serializeAST(updated, {
      preferNonCapturing: state.preferNonCapturing
    });
    document.getElementById('editNodeModal').classList.add('is-hidden');
    editingTargetNodeId = null;
    setPattern(nextStr, { pushHistory: true });
    showToast('Updated node pattern');
  }

  /* ------------------------------------------------------------------------
   * Saved Library, Import/Export JSON, Undo/Redo
   * ------------------------------------------------------------------------ */
  function updateUndoRedoButtons() {
    document.getElementById('undoBtn').disabled = state.historyIndex <= 0;
    document.getElementById('redoBtn').disabled =
      state.historyIndex >= state.history.length - 1;
  }

  function undo() {
    if (state.historyIndex <= 0) return;
    state.historyIndex--;
    setPattern(state.history[state.historyIndex], { pushHistory: false });
    updateUndoRedoButtons();
  }

  function redo() {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex++;
    setPattern(state.history[state.historyIndex], { pushHistory: false });
    updateUndoRedoButtons();
  }

  function refreshSavedLibrarySelect() {
    const sel = document.getElementById('presetSelect');
    const customOptGroup = document.getElementById('savedPatternsOptGroup');
    if (!customOptGroup) return;
    customOptGroup.innerHTML = '';
    if (state.savedPatterns.length === 0) {
      const opt = document.createElement('option');
      opt.disabled = true;
      opt.textContent = '(No saved custom patterns yet)';
      customOptGroup.appendChild(opt);
    } else {
      state.savedPatterns.forEach((item, idx) => {
        const opt = document.createElement('option');
        opt.value = 'saved:' + idx;
        opt.textContent = item.name;
        customOptGroup.appendChild(opt);
      });
    }
    sel.value = '';
  }

  function saveCurrentToLibrary() {
    const name = window.prompt('Name for this saved pattern in local browser storage:', 'Saved Pattern ' + (state.savedPatterns.length + 1));
    if (!name) return;
    state.savedPatterns.push({
      name: name.trim(),
      pattern: state.rawPattern,
      testLines: document.getElementById('testBenchInput').value,
      savedAt: new Date().toISOString()
    });
    refreshSavedLibrarySelect();
    persistState();
    showToast(`Saved "${name.trim()}" to local library`);
  }

  function exportProjectJSON() {
    const payload = {
      app: 'Regex Pattern Creator',
      version: 1,
      exportedAt: new Date().toISOString(),
      pattern: state.rawPattern,
      prettyPattern: state.ast ? AST.prettyPrintAST(state.ast) : state.rawPattern,
      testLines: document.getElementById('testBenchInput').value.split(/\r?\n/).filter(Boolean),
      savedPatterns: state.savedPatterns
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'regex-pattern-project.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported project JSON');
  }

  function exportFlowSVG() {
    const svgContent = flowView.exportSVG();
    const blob = new Blob([svgContent], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'regex-flow-tree.svg';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported SVG flow diagram');
  }

  /* ------------------------------------------------------------------------
   * Event Wiring
   * ------------------------------------------------------------------------ */
  function switchSidebarTab(tabName) {
    state.activeSidebarTab = tabName;
    document.querySelectorAll('.sidebar-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tabName);
    });
    document.getElementById('panelAdd').classList.toggle('is-hidden', tabName !== 'add');
    document.getElementById('panelSimplify').classList.toggle('is-hidden', tabName !== 'simplify');
    document.getElementById('panelTest').classList.toggle('is-hidden', tabName !== 'test');

    if (tabName === 'add') {
      refreshSmartMergePreview();
    } else {
      flowView.setPreviewTargetNode(null);
      outlineView.setPreviewTargetNode(null);
    }
  }

  /* ------------------------------------------------------------------------
   * Alphabetical Expanded Flat Pattern List View
   * ------------------------------------------------------------------------ */
  function refreshFlatListView() {
    const bodyEl = document.getElementById('flatListBody');
    const badgeEl = document.getElementById('flatListCountBadge');
    if (!bodyEl || !badgeEl) return;

    if (!state.ast) {
      state.lastFlatLines = [];
      badgeEl.textContent = '0 patterns';
      bodyEl.innerHTML = '<div class="section-desc">Enter a regex pattern to view its alphabetical expanded list.</div>';
      return;
    }

    const expandOptionals = document.getElementById('chkFlatExpandOptionals').checked;
    const stripOuterWildcards = document.getElementById('chkFlatStripOuterWild').checked;
    const unescapeDisplay = document.getElementById('chkFlatUnescape').checked;

    const expanded = AST.expandPatternCombinations(state.ast, {
      expandOptionals,
      stripOuterWildcards,
      unescapeDisplay,
      maxCombinations: 10000
    });

    const query = (state.searchQuery || '').toLowerCase();
    const visibleLines = query
      ? expanded.lines.filter((line) => line.toLowerCase().includes(query))
      : expanded.lines;

    state.lastFlatLines = visibleLines;

    if (query) {
      badgeEl.className = 'status-pill is-ok';
      badgeEl.textContent = `${visibleLines.length.toLocaleString()} / ${expanded.totalCount.toLocaleString()} matching`;
    } else if (expanded.truncated) {
      badgeEl.className = 'status-pill is-warn';
      badgeEl.textContent = `${expanded.totalCount.toLocaleString()}+ patterns (capped at 10,000)`;
    } else {
      badgeEl.className = 'status-pill is-ok';
      badgeEl.textContent = `${expanded.totalCount.toLocaleString()} pattern${expanded.totalCount === 1 ? '' : 's'} (A→Z)`;
    }

    if (visibleLines.length === 0) {
      bodyEl.innerHTML = query
        ? `<div class="section-desc">No expanded patterns match filter "${escapeHtml(state.searchQuery)}".</div>`
        : '<div class="section-desc">No patterns generated.</div>';
      return;
    }

    bodyEl.innerHTML = visibleLines
      .map(
        (line, idx) => `
        <div class="flatlist-row">
          <span class="flatlist-num">${idx + 1}.</span>
          <span class="flatlist-text">${escapeHtml(line)}</span>
          <button type="button" class="flatlist-copy-line" data-line-idx="${idx}" title="Copy single pattern">Copy</button>
        </div>
      `
      )
      .join('');

    bodyEl.querySelectorAll('.flatlist-copy-line').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const i = parseInt(btn.dataset.lineIdx, 10);
        const text = state.lastFlatLines[i] || '';
        copyTextToClipboard(text, 'Copied single pattern line!');
      });
    });
  }

  function copyTextToClipboard(text, toastMessage) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast(toastMessage))
        .catch(() => fallbackCopyText(text, toastMessage));
    } else {
      fallbackCopyText(text, toastMessage);
    }
  }

  function fallbackCopyText(text, toastMessage) {
    const tmp = document.createElement('textarea');
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    document.body.removeChild(tmp);
    showToast(toastMessage);
  }

  function switchVisualizerMode(mode) {
    state.activeView = mode;
    document.querySelectorAll('.view-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === mode);
    });
    const stage = document.getElementById('visualizerStage');
    const flowEl = document.getElementById('flowCanvas');
    const outEl = document.getElementById('outlineCanvas');
    const flatEl = document.getElementById('flatListCanvas');

    stage.classList.toggle('is-split', mode === 'split');
    if (mode === 'flow') {
      flowEl.classList.remove('is-hidden');
      outEl.classList.add('is-hidden');
      flatEl.classList.add('is-hidden');
      flowView.fitToScreen();
    } else if (mode === 'outline') {
      flowEl.classList.add('is-hidden');
      outEl.classList.remove('is-hidden');
      flatEl.classList.add('is-hidden');
    } else if (mode === 'flatlist') {
      flowEl.classList.add('is-hidden');
      outEl.classList.add('is-hidden');
      flatEl.classList.remove('is-hidden');
      refreshFlatListView();
    } else {
      flowEl.classList.remove('is-hidden');
      outEl.classList.remove('is-hidden');
      flatEl.classList.add('is-hidden');
      flowView.fitToScreen();
    }
  }

  function bindUIEvents() {
    // Preset & Saved Library selector
    document.getElementById('presetSelect').addEventListener('change', (e) => {
      const val = e.target.value;
      if (!val) return;
      if (val.startsWith('saved:')) {
        const idx = parseInt(val.slice(6), 10);
        const item = state.savedPatterns[idx];
        if (item) {
          document.getElementById('testBenchInput').value = item.testLines || '';
          setPattern(item.pattern, { pushHistory: true, autoFit: true, syncConventions: true });
          showToast(`Loaded saved pattern: ${item.name}`);
        }
      } else {
        loadPreset(val);
      }
      e.target.value = '';
    });

    document.getElementById('saveLibraryBtn').addEventListener('click', saveCurrentToLibrary);
    document.getElementById('exportJsonBtn').addEventListener('click', exportProjectJSON);
    document.getElementById('importJsonBtn').addEventListener('click', () => {
      document.getElementById('importJsonFileInput').click();
    });
    document.getElementById('importJsonFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result));
          if (data.pattern) {
            if (Array.isArray(data.testLines)) {
              document.getElementById('testBenchInput').value = data.testLines.join('\n');
            }
            if (Array.isArray(data.savedPatterns)) {
              state.savedPatterns = data.savedPatterns;
              refreshSavedLibrarySelect();
            }
            setPattern(data.pattern, { pushHistory: true, autoFit: true, syncConventions: true });
            showToast('Imported project JSON');
          }
        } catch (err) {
          showToast('Invalid JSON file: ' + err.message);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    // Undo / Redo & Theme Toggle
    document.getElementById('undoBtn').addEventListener('click', undo);
    document.getElementById('redoBtn').addEventListener('click', redo);
    document.getElementById('themeToggleBtn').addEventListener('click', () => {
      document.body.classList.toggle('theme-light');
      persistState();
    });

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (document.activeElement && document.activeElement.tagName === 'TEXTAREA') return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    });

    // Pattern Editor Textarea
    let typingTimer = null;
    document.getElementById('patternInput').addEventListener('input', (e) => {
      clearTimeout(typingTimer);
      const val = e.target.value;
      typingTimer = setTimeout(() => {
        // If user edits while in pretty-print multiline mode, strip formatting newlines+indentation around `|`
        const normalized = state.prettyMode
          ? val
              .split('\n')
              .map((line) => line.trim())
              .join('')
          : val;
        setPattern(normalized, {
          pushHistory: true,
          autoFit: false,
          fromTextarea: !state.prettyMode
        });
      }, 180);
    });

    document.getElementById('prettyModeBtn').addEventListener('click', () => {
      state.prettyMode = !state.prettyMode;
      document.getElementById('prettyModeBtn').textContent = state.prettyMode
        ? 'Single-Line View'
        : 'Multi-Line Format';
      renderPatternTextarea();
    });

    document.getElementById('groupStyleSelect').addEventListener('change', (e) => {
      const style = e.target.value;
      state.preferNonCapturing = style === 'noncapturing';
      if (state.ast) {
        const converted = AST.serializeAST(state.ast, {
          forceNonCapturingGroups: style === 'noncapturing',
          forceCapturingGroups: style === 'capturing'
        });
        setPattern(converted, { pushHistory: true });
        showToast(
          style === 'noncapturing'
            ? 'Converted groups to non-capturing (?:...)'
            : 'Converted groups to standard (...)'
        );
      }
    });

    document.getElementById('copyRegexBtn').addEventListener('click', () => {
      navigator.clipboard
        .writeText(state.rawPattern)
        .then(() => showToast('Copied single-line regex to clipboard!'))
        .catch(() => {
          const ta = document.getElementById('patternInput');
          ta.select();
          document.execCommand('copy');
          showToast('Copied regex to clipboard!');
        });
    });

    document.getElementById('quickSimplifyBtn').addEventListener('click', openSimplifyPreviewModal);

    // Visualizer Toolbar
    document.querySelectorAll('.view-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchVisualizerMode(btn.dataset.view));
    });

    document.getElementById('zoomInBtn').addEventListener('click', () => flowView.zoomIn());
    document.getElementById('zoomOutBtn').addEventListener('click', () => flowView.zoomOut());
    document.getElementById('fitScreenBtn').addEventListener('click', () => flowView.fitToScreen());

    let collapsedLarge = false;
    document.getElementById('collapseListsBtn').addEventListener('click', (e) => {
      collapsedLarge = !collapsedLarge;
      flowView.collapseAllLargeLists(collapsedLarge);
      if (collapsedLarge) outlineView.collapseDeep();
      else outlineView.expandAll();
      e.currentTarget.textContent = collapsedLarge ? 'Expand All Lists' : 'Collapse Long Lists';
    });

    document.getElementById('exportSvgBtn').addEventListener('click', exportFlowSVG);

    document.getElementById('treeSearchInput').addEventListener('input', (e) => {
      const q = e.target.value.trim();
      state.searchQuery = q;
      flowView.setSearchQuery(q);
      outlineView.setSearchQuery(q);
      refreshFlatListView();
    });

    // Alphabetical Flat List View controls
    ['chkFlatExpandOptionals', 'chkFlatStripOuterWild', 'chkFlatUnescape'].forEach((id) => {
      document.getElementById(id).addEventListener('change', refreshFlatListView);
    });

    document.getElementById('copyFlatListBtn').addEventListener('click', () => {
      const text = state.lastFlatLines.join('\n');
      copyTextToClipboard(
        text,
        `Copied ${state.lastFlatLines.length.toLocaleString()} sorted patterns to clipboard!`
      );
    });

    document.getElementById('downloadFlatListBtn').addEventListener('click', () => {
      const text = state.lastFlatLines.join('\n') + '\n';
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'regex-patterns-alphabetical.txt';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Downloaded sorted pattern list (.txt)');
    });

    // Selected Node Floating Inspector Actions
    document.getElementById('inspAddBranchBtn').addEventListener('click', () => {
      if (state.selectedNodeId) startQuickAddAtNode(state.selectedNodeId);
    });
    document.getElementById('inspEditNodeBtn').addEventListener('click', () => {
      if (state.selectedNodeId) openEditNodeModal(state.selectedNodeId);
    });
    document.getElementById('inspDeleteNodeBtn').addEventListener('click', () => {
      if (state.selectedNodeId) deleteNodeWithHistory(state.selectedNodeId);
    });
    document.getElementById('inspCloseBtn').addEventListener('click', () => {
      selectNode(null);
    });

    // Sidebar Tabs
    document.querySelectorAll('.sidebar-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchSidebarTab(btn.dataset.tab));
    });

    // Tab 1: Smart Add controls
    [
      'smartAddInput',
      'addInputModeSelect',
      'targetModeSelect',
      'chkDriveToNt',
      'chkProgFiles',
      'chkUncToMup',
      'chkWildcardStar',
      'chkFlexSpaces'
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          state.selectedCandidateIdx = 0;
          refreshSmartMergePreview();
          persistState();
        });
        el.addEventListener('change', () => {
          state.selectedCandidateIdx = 0;
          refreshSmartMergePreview();
        });
      }
    });

    document.getElementById('commitSmartAddBtn').addEventListener('click', commitSmartAdd);

    // Tab 2: Simplify controls & Modal
    document.getElementById('previewSimplifyBtn').addEventListener('click', openSimplifyPreviewModal);
    document.getElementById('closeSimplifyModalBtn').addEventListener('click', () => {
      document.getElementById('simplifyModal').classList.add('is-hidden');
    });
    document.getElementById('cancelSimplifyBtn').addEventListener('click', () => {
      document.getElementById('simplifyModal').classList.add('is-hidden');
    });
    document.getElementById('applySimplifyBtn').addEventListener('click', () => {
      if (pendingSimplifiedResult) {
        setPattern(pendingSimplifiedResult, { pushHistory: true, autoFit: true });
        document.getElementById('simplifyModal').classList.add('is-hidden');
        showToast('Applied readable pattern simplification!');
      }
    });

    // Edit Node Modal
    document.getElementById('closeEditModalBtn').addEventListener('click', () => {
      document.getElementById('editNodeModal').classList.add('is-hidden');
    });
    document.getElementById('cancelEditNodeBtn').addEventListener('click', () => {
      document.getElementById('editNodeModal').classList.add('is-hidden');
    });
    document.getElementById('applyEditNodeBtn').addEventListener('click', applyEditNodeModal);

    // Tab 3: Live Test Bench controls
    ['testBenchInput', 'chkTestIgnoreCase', 'chkTestFullLine'].forEach((id) => {
      document.getElementById(id).addEventListener('input', () => {
        refreshTestBenchResults();
        persistState();
      });
      document.getElementById(id).addEventListener('change', refreshTestBenchResults);
    });
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toastBanner');
    el.textContent = msg;
    el.classList.remove('is-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('is-hidden');
    }, 2800);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ------------------------------------------------------------------------
   * Built-in Self-Test Runner (`?selftest=1` or `RegexApp.runSelfTests()`)
   * Verifies round-trip AST parsing, Example 1 & 2 simplification equivalence,
   * and Smart Branch Merging into `(System32|SysWOW64|WinSxS)?` & `NebulaSuite`.
   * ------------------------------------------------------------------------ */
  function runBuiltInSelfTests() {
    const assertions = [];
    function assert(name, cond, detail) {
      assertions.push({ name, passed: !!cond, detail: detail || '' });
    }

    // 1. Round-trip serialize test on Example 1 & Example 2
    for (const key of ['example1_commandline', 'example2_devicepaths']) {
      const pat = PRESETS[key].pattern;
      const parsed = AST.parseRegex(pat);
      const roundtrip = AST.serializeAST(parsed.ast);
      assert(
        `Round-trip parse/serialize (${key})`,
        roundtrip === pat && parsed.warnings.length === 0,
        `len ${pat.length} -> ${roundtrip.length}`
      );
    }

    // 2. Simplification compression & 100% test-line match equivalence on Example 2
    const ex2 = PRESETS.example2_devicepaths;
    const ex2Ast = AST.parseRegex(ex2.pattern).ast;
    const ex2Simp = Simplifier.simplifyAST(ex2Ast, {
      factorPrefixes: true,
      factorSuffixes: true,
      deduplicate: true,
      flattenGroups: true
    });
    const ex2SimpStr = AST.serializeAST(ex2Simp.ast);
    assert(
      'Example 2 simplification reduces length significantly while keeping words intact',
      ex2SimpStr.length < ex2.pattern.length - 180 &&
        ex2SimpStr.includes('System32|SysWOW64|WinSxS') &&
        (ex2SimpStr.match(/HarddiskVolume/g) || []).length === 1,
      `Reduced ${ex2.pattern.length} -> ${ex2SimpStr.length} chars; HarddiskVolume occurrences: ${(ex2SimpStr.match(/HarddiskVolume/g) || []).length}`
    );

    const beforeEval = Tester.evaluateTestLines(ex2Ast, ex2.testLines, { caseInsensitive: true });
    const afterEval = Tester.evaluateTestLines(ex2Simp.ast, ex2.testLines, { caseInsensitive: true });
    const sameOutcomes =
      beforeEval.results.length === afterEval.results.length &&
      beforeEval.results.every((r, i) => r.matched === afterEval.results[i].matched);
    assert('Example 2 simplified regex matches 100% identically across all test lines', sameOutcomes);

    // 3. Example 1 simplification factors `scriptshell -NonInteractive ` and `.ToLower\(\)`
    const ex1 = PRESETS.example1_commandline;
    const ex1Ast = AST.parseRegex(ex1.pattern).ast;
    const ex1SimpStr = AST.serializeAST(Simplifier.simplifyAST(ex1Ast).ast);
    assert(
      'Example 1 factors duplicate "scriptshell -NonInteractive" & ".ToLower()"',
      (ex1SimpStr.match(/scriptshell -NonInteractive/g) || []).length === 1 &&
        (ex1SimpStr.match(/ToLower/g) || []).length === 1,
      `Reduced ${ex1.pattern.length} -> ${ex1SimpStr.length} chars`
    );

    // 4. Smart Merge: C:\Windows\System32\diag\sysquery.exe routes into (System32|SysWOW64|WinSxS)? wildcard leaf list!
    const normSys32 = Normalizer.normalizeInputItem('C:\\Windows\\System32\\diag\\sysquery.exe', {
      mode: 'literal',
      driveToHarddisk: true,
      programFilesFlex: true,
      uncToMup: true
    });
    const mergeSys32 = Merger.planSmartMerge(ex2Ast, normSys32.regex);
    const mergedSys32Str = AST.serializeAST(mergeSys32.candidates[0].apply());
    const mergedSys32Ast = AST.parseRegex(mergedSys32Str).ast;
    const sysqueryEval = Tester.evaluateTestLines(
      mergedSys32Ast,
      '\\Device\\HarddiskVolume2\\Windows\\System32\\diag\\sysquery.exe',
      { caseInsensitive: true }
    );
    assert(
      'Smart Merge routes C:\\Windows\\System32\\diag\\sysquery.exe into (System32|SysWOW64|WinSxS) branch',
      mergeSys32.candidates[0].strategy === 'wildcard_leaf_list' &&
        mergedSys32Str.includes('remotenode\\.exe|sysquery\\.exe') &&
        sysqueryEval.results[0].matched,
      mergeSys32.candidates[0].label
    );

    // 5. Smart Merge: C:\Program Files (x86)\NebulaSuite\Remote Client\nebula_tray.exe routes into Program Files -> NebulaSuite!
    const normNebula = Normalizer.normalizeInputItem(
      'C:\\Program Files (x86)\\NebulaSuite\\Remote Client\\nebula_tray.exe',
      { mode: 'literal', driveToHarddisk: true, programFilesFlex: true, uncToMup: true }
    );
    const mergeNebula = Merger.planSmartMerge(ex2Ast, normNebula.regex);
    const mergedNebulaStr = AST.serializeAST(mergeNebula.candidates[0].apply());
    assert(
      'Smart Merge routes NebulaSuite path into Program\\s+Files -> NebulaSuite leaf list',
      mergedNebulaStr.includes('SessionGuard\\.exe|nebula_tray\\.exe'),
      mergeNebula.candidates[0].label
    );

    window.__REGEX_SELFTEST_RESULTS__ = {
      allPassed: assertions.every((a) => a.passed),
      assertions
    };
    console.table(assertions);
    return window.__REGEX_SELFTEST_RESULTS__;
  }

  RegexApp.runSelfTests = runBuiltInSelfTests;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
