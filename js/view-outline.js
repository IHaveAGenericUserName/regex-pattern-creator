/* ==========================================================================
 * RegexApp - Collapsible Hierarchical Outline Tree View
 * Fast, scannable folder-like outline view of nested groups & alternations,
 * with inline "+ Branch", "Edit", and "Delete" actions.
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;

  function createOutlineTreeView(containerEl, callbacks) {
    const cb = callbacks || {};
    let currentAst = null;
    let selectedNodeId = null;
    let previewTargetNodeId = null;
    let tracedNodeIds = new Set();
    let searchQuery = '';
    const collapsedIds = new Set();

    function render() {
      containerEl.innerHTML = '';
      if (!currentAst) {
        containerEl.innerHTML = '<div class="empty-state">Enter or load a regex pattern to view its outline tree.</div>';
        return;
      }

      const rootUl = document.createElement('ul');
      rootUl.className = 'outline-list outline-root';
      renderNodeIntoList(currentAst, rootUl, 0, 'Pattern Root', { feedsExe: false, feedsFolder: false });
      containerEl.appendChild(rootUl);
    }

    function renderNodeIntoList(node, parentUl, depth, roleBadge, ctx) {
      const context = ctx || { feedsExe: false, feedsFolder: false };
      if (!node) return;

      // Simplify display: unwrap pure Group wrapping an Alternation so users don't see double indentation for every `(...)`
      if (
        node.type === 'Group' &&
        (node.kind === 'capturing' || node.kind === 'noncapturing') &&
        node.body &&
        node.body.type === 'Alternation'
      ) {
        const badge =
          node.kind === 'noncapturing'
            ? `OR (?:…) · ${node.body.branches.length}`
            : `OR (…) · ${node.body.branches.length}`;
        renderAlternationItem(node.body, parentUl, depth, badge, node, context);
        return;
      }

      if (node.type === 'Alternation') {
        renderAlternationItem(
          node,
          parentUl,
          depth,
          `OR · ${node.branches.length} branches`,
          null,
          context
        );
        return;
      }

      if (
        node.type === 'Quantifier' &&
        node.body &&
        (node.body.type === 'Group' || node.body.type === 'Alternation')
      ) {
        const alt =
          node.body.type === 'Group' && node.body.body && node.body.body.type === 'Alternation'
            ? node.body.body
            : node.body.type === 'Alternation'
            ? node.body
            : null;
        const qLabel =
          node.symbol === '?'
            ? 'OPTIONAL ?'
            : `REPEAT ${node.symbol}`;

        if (alt) {
          renderAlternationItem(
            alt,
            parentUl,
            depth,
            `${qLabel} · ${alt.branches.length} options`,
            node,
            context
          );
          return;
        }
      }

      if (node.type === 'Sequence' || node.type === 'Literal') {
        const cards = AST.groupSequenceForDisplay(node);
        // If this sequence is a single card, render directly as a leaf row
        if (cards.length <= 1) {
          const single = cards[0] || node;
          renderLeafRow(single, parentUl, depth, roleBadge, node.id, context);
          return;
        }

        const li = document.createElement('li');
        li.className = 'outline-item';
        const isCollapsed = collapsedIds.has(node.id);
        const isTraced =
          tracedNodeIds.has(node.id) ||
          cards.every((c) => isCardTraced(c));

        // Build readable summary preview of the sequence
        const summaryText = cards
          .map((c) => {
            if (c.type === 'Alternation' || (c.type === 'Group' && c.body && c.body.type === 'Alternation')) {
              const branches = c.type === 'Alternation' ? c.branches : c.body.branches;
              return `(${branches.length} branches)`;
            }
            return AST.formatNodeDisplayText(c);
          })
          .join(' → ');

        const row = buildRowElement({
          nodeId: node.id,
          hasChildren: true,
          isCollapsed,
          badgeText: roleBadge || `SEQ · ${cards.length} steps`,
          badgeClass: 'badge-seq',
          labelText: summaryText,
          isSelected: selectedNodeId === node.id,
          isPreviewTarget: previewTargetNodeId === node.id,
          isTraced,
          allowAddBranch: true,
          onToggle: () => {
            toggleCollapse(node.id);
          }
        });

        li.appendChild(row);

        if (!isCollapsed) {
          const childUl = document.createElement('ul');
          childUl.className = 'outline-list';
          cards.forEach((card, idx) => {
            const isLast = idx === cards.length - 1;
            const nextCard = !isLast ? cards[idx + 1] : null;
            const nextIsExeExt = nextCard && AST.isExecutableExtensionCard(nextCard);
            const nextIsFolderSep = nextCard && AST.isFolderFollowingCard(nextCard);
            renderNodeIntoList(card, childUl, depth + 1, `Step ${idx + 1}`, {
              feedsExe: (isLast && context.feedsExe) || !!nextIsExeExt,
              feedsFolder: (isLast && context.feedsFolder) || !!nextIsFolderSep
            });
          });
          li.appendChild(childUl);
        }
        parentUl.appendChild(li);
        return;
      }

      renderLeafRow(node, parentUl, depth, roleBadge, node.id, context);
    }

    function renderAlternationItem(altNode, parentUl, depth, badgeText, outerWrapperNode, ctx) {
      const li = document.createElement('li');
      li.className = 'outline-item';
      const primaryId = altNode.id;
      const isCollapsed = collapsedIds.has(primaryId);
      const isSelected =
        selectedNodeId === primaryId ||
        (outerWrapperNode && selectedNodeId === outerWrapperNode.id);
      const isPreviewTarget =
        previewTargetNodeId === primaryId ||
        (outerWrapperNode && previewTargetNodeId === outerWrapperNode.id);
      const isTraced =
        tracedNodeIds.has(primaryId) ||
        altNode.branches.some((b) => tracedNodeIds.has(b.id));

      const samplePreview = altNode.branches
        .slice(0, 3)
        .map((b) => AST.formatNodeDisplayText(b).slice(0, 26))
        .join('  |  ');
      const moreSuffix =
        altNode.branches.length > 3 ? `  (+${altNode.branches.length - 3} more)` : '';

      const row = buildRowElement({
        nodeId: primaryId,
        hasChildren: true,
        isCollapsed,
        badgeText,
        badgeClass: 'badge-alt',
        labelText: samplePreview + moreSuffix,
        isSelected,
        isPreviewTarget,
        isTraced,
        allowAddBranch: true,
        onToggle: () => toggleCollapse(primaryId)
      });

      li.appendChild(row);

      if (!isCollapsed) {
        const childUl = document.createElement('ul');
        childUl.className = 'outline-list';
        altNode.branches.forEach((branch, idx) => {
          renderNodeIntoList(branch, childUl, depth + 1, `Branch ${idx + 1}`, ctx);
        });
        li.appendChild(childUl);
      }

      parentUl.appendChild(li);
    }

    function renderLeafRow(item, parentUl, depth, roleBadge, fallbackId, ctx) {
      const context = ctx || {};
      const li = document.createElement('li');
      li.className = 'outline-item';
      const label = AST.formatNodeDisplayText(item);
      const nodeId = item.id || fallbackId;

      let badgeText = roleBadge || item.type;
      let badgeClass = 'badge-lit';
      const isSep = /^\$?[\\/]+$/.test(label);
      const isExe =
        !isSep &&
        (/\.(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|scr|com|cpl)\b/i.test(label) ||
          /^\.(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|scr|com|cpl)$/i.test(label.trim()) ||
          (context.feedsExe && !/[\\/]$/.test(label)));

      if (item.type === 'Quantifier' && item.body && item.body.type === 'Dot') {
        badgeText = 'WILDCARD';
        badgeClass = 'badge-wild';
      } else if (item.type === 'Anchor') {
        badgeText = 'ANCHOR';
        badgeClass = 'badge-anchor';
      } else if (item.type === 'CharClass' || item.type === 'Escape') {
        badgeText = 'CLASS';
        badgeClass = 'badge-class';
      } else if (isSep) {
        badgeText = 'SEP';
      } else if (isExe) {
        badgeText = 'BINARY';
        badgeClass = 'badge-exe';
      } else if (/[\\/]/.test(label) || context.feedsFolder) {
        badgeText = 'FOLDER';
        badgeClass = 'badge-folder';
      }

      const row = buildRowElement({
        nodeId,
        sourceIds: item.sourceIds,
        hasChildren: false,
        isCollapsed: false,
        badgeText,
        badgeClass,
        labelText: label,
        isSelected:
          selectedNodeId === nodeId ||
          (item.sourceIds && item.sourceIds.includes(selectedNodeId)),
        isPreviewTarget:
          previewTargetNodeId === nodeId ||
          (item.sourceIds && item.sourceIds.includes(previewTargetNodeId)),
        isTraced: isCardTraced(item),
        allowAddBranch: true
      });

      li.appendChild(row);
      parentUl.appendChild(li);
    }

    function isCardTraced(item) {
      if (!item || tracedNodeIds.size === 0) return false;
      if (tracedNodeIds.has(item.id)) return true;
      if (item.sourceIds && item.sourceIds.some((id) => tracedNodeIds.has(id))) return true;
      return false;
    }

    function buildRowElement(cfg) {
      const row = document.createElement('div');
      const classes = ['outline-row'];
      if (cfg.isSelected) classes.push('is-selected');
      if (cfg.isPreviewTarget) classes.push('is-preview-target');
      if (cfg.isTraced) classes.push('is-traced');
      if (
        searchQuery &&
        cfg.labelText.toLowerCase().includes(searchQuery.toLowerCase())
      ) {
        classes.push('is-search-hit');
      }
      row.className = classes.join(' ');
      row.dataset.nodeId = cfg.nodeId;

      // Disclosure caret
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'outline-caret' + (cfg.hasChildren ? '' : ' is-leaf');
      toggleBtn.textContent = cfg.hasChildren ? (cfg.isCollapsed ? '▸' : '▾') : '•';
      if (cfg.hasChildren && cfg.onToggle) {
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          cfg.onToggle();
        });
      }
      row.appendChild(toggleBtn);

      // Type/Role badge
      const badge = document.createElement('span');
      badge.className = 'outline-badge ' + (cfg.badgeClass || '');
      badge.textContent = cfg.badgeText;
      row.appendChild(badge);

      // Readable text label
      const label = document.createElement('span');
      label.className = 'outline-label';
      label.textContent = cfg.labelText;
      row.appendChild(label);

      // Quick inline action buttons
      const actions = document.createElement('div');
      actions.className = 'outline-actions';

      if (cfg.allowAddBranch) {
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'outline-act-btn';
        addBtn.title = 'Add sibling/child branch here';
        addBtn.textContent = '+ Branch';
        addBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (cb.onQuickAddAtNode) cb.onQuickAddAtNode(cfg.nodeId);
        });
        actions.appendChild(addBtn);
      }

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'outline-act-btn';
      editBtn.title = 'Edit this node sub-pattern';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cb.onEditNode) cb.onEditNode(cfg.nodeId);
      });
      actions.appendChild(editBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'outline-act-btn is-danger';
      delBtn.title = 'Delete this branch/node';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cb.onDeleteNode) cb.onDeleteNode(cfg.nodeId);
      });
      actions.appendChild(delBtn);

      row.appendChild(actions);

      row.addEventListener('click', () => {
        if (cb.onSelectNode) cb.onSelectNode(cfg.nodeId);
      });

      return row;
    }

    function toggleCollapse(id) {
      if (collapsedIds.has(id)) collapsedIds.delete(id);
      else collapsedIds.add(id);
      render();
    }

    function expandAll() {
      collapsedIds.clear();
      render();
    }

    function collapseDeep() {
      collapsedIds.clear();
      if (!currentAst) return;
      (function walk(n, d) {
        if (!n) return;
        if (d >= 2 && (n.type === 'Alternation' || n.type === 'Sequence')) {
          collapsedIds.add(n.id);
        }
        if (n.type === 'Group' || n.type === 'Quantifier') walk(n.body, d);
        else if (n.type === 'Sequence') n.elements.forEach((e) => walk(e, d + 1));
        else if (n.type === 'Alternation') n.branches.forEach((b) => walk(b, d + 1));
      })(currentAst, 0);
      render();
    }

    return {
      setAST(ast) {
        currentAst = ast;
        render();
      },
      setSelectedNode(id) {
        selectedNodeId = id;
        render();
      },
      setPreviewTargetNode(id) {
        previewTargetNodeId = id;
        render();
        if (id) {
          const el = containerEl.querySelector(`[data-node-id="${id}"]`);
          if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      },
      setTracedNodes(ids) {
        tracedNodeIds = new Set(ids || []);
        render();
      },
      setSearchQuery(q) {
        searchQuery = q || '';
        render();
      },
      expandAll,
      collapseDeep
    };
  }

  RegexApp.OutlineView = {
    createOutlineTreeView
  };
})();
