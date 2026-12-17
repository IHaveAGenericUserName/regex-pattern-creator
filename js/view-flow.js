/* ==========================================================================
 * RegexApp - Interactive SVG Left-to-Right Flow Graph (Railroad Visualizer)
 * Supports pan, wheel-zoom, fit-to-view, collapsible large branch lists,
 * node selection, merge-preview target highlight, and live match branch trace.
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CHAR_WIDTH = 7.5;
  const NODE_HEIGHT = 32;
  const H_GAP = 26;
  const V_GAP = 12;
  const ALT_PAD_X = 28;
  const OPT_PAD_TOP = 18;
  const OPT_PAD_X = 18;
  const COLLAPSE_THRESHOLD = 7; // Alternations with >= 8 pure leaf items get a toggleable compact pill option

  function createFlowGraphView(containerEl, callbacks) {
    const cb = callbacks || {};
    let currentAst = null;
    let selectedNodeId = null;
    let previewTargetNodeId = null;
    let tracedNodeIds = new Set();
    let searchQuery = '';
    const collapsedAltIds = new Set(); // tracks alternations user collapsed

    // Pan & Zoom state
    let scale = 1;
    let panX = 28;
    let panY = 28;
    let isPanning = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let lastGraphWidth = 600;
    let lastGraphHeight = 400;

    // Build SVG shell
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'flow-svg');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');

    const defs = document.createElementNS(SVG_NS, 'defs');
    defs.innerHTML = `
      <filter id="glow-trace" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="0" stdDeviation="3" flood-color="#10b981" flood-opacity="0.55"/>
      </filter>
      <filter id="glow-target" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="0" stdDeviation="4" flood-color="#38bdf8" flood-opacity="0.65"/>
      </filter>
    `;
    svg.appendChild(defs);

    const viewport = document.createElementNS(SVG_NS, 'g');
    viewport.setAttribute('class', 'flow-viewport');
    svg.appendChild(viewport);

    containerEl.innerHTML = '';
    containerEl.appendChild(svg);

    function applyTransform() {
      viewport.setAttribute('transform', `translate(${panX.toFixed(1)}, ${panY.toFixed(1)}) scale(${scale.toFixed(3)})`);
      if (cb.onZoomChange) cb.onZoomChange(Math.round(scale * 100));
    }

    // Mouse pan & wheel zoom interactions
    svg.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.flow-node-group') || e.target.closest('.flow-collapse-pill')) return;
      isPanning = true;
      dragStartX = e.clientX - panX;
      dragStartY = e.clientY - panY;
      svg.classList.add('is-panning');
    });

    window.addEventListener('mousemove', (e) => {
      if (!isPanning) return;
      panX = e.clientX - dragStartX;
      panY = e.clientY - dragStartY;
      applyTransform();
    });

    window.addEventListener('mouseup', () => {
      if (isPanning) {
        isPanning = false;
        svg.classList.remove('is-panning');
      }
    });

    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        const zoomFactor = e.deltaY < 0 ? 1.12 : 0.89;
        const newScale = Math.min(2.6, Math.max(0.18, scale * zoomFactor));

        // Zoom centered at cursor
        panX = mouseX - ((mouseX - panX) / scale) * newScale;
        panY = mouseY - ((mouseY - panY) / scale) * newScale;
        scale = newScale;
        applyTransform();
      },
      { passive: false }
    );

    /* ----------------------------------------------------------------------
     * Layout Engine: Recursively computes bounding box { width, height, midY, render(parentG, x, y) }
     * `ctx` carries { feedsExe, feedsFolder } leftward into preceding groups/alternations:
     * - `feedsExe`: right rail flows into a factored `.exe`/`.ps1` extension -> colors binary stems Green!
     * - `feedsFolder`: right rail flows into a `\` or `$\` path separator -> colors folder names
     *   like `(System32|SysWOW64|WinSxS)` and `(core|pkgshare|opsadmin)` Purple!
     * ---------------------------------------------------------------------- */
    function buildLayout(node, ctx) {
      const context = ctx || { feedsExe: false, feedsFolder: false };
      if (!node) return buildTerminalCard({ id: 'empty', type: 'Literal', value: '(empty)' }, 'empty');

      // Unwrap pure capturing/noncapturing Group if not quantified, while attaching group frame metadata
      if (node.type === 'Group') {
        if (node.kind === 'inlineFlag') {
          return buildTerminalCard(node, 'flag', `FLAG (?${node.flags})`);
        }
        if (
          node.kind === 'lookahead' ||
          node.kind === 'negLookahead' ||
          node.kind === 'lookbehind' ||
          node.kind === 'negLookbehind'
        ) {
          return buildTerminalCard(node, 'warning', AST.serializeAST(node));
        }
        const innerLayout = buildLayout(node.body, context);
        // Propagate group's node ID so clicking or tracing the group works seamlessly
        innerLayout.wrapperGroupId = node.id;
        return innerLayout;
      }

      if (node.type === 'Quantifier') {
        const isDotWild = node.body && node.body.type === 'Dot';
        const isSimpleEscapeQuant =
          node.body && (node.body.type === 'Escape' || node.body.type === 'CharClass');
        if (isDotWild) {
          return buildTerminalCard(node, 'wildcard', AST.formatNodeDisplayText(node));
        }
        if (isSimpleEscapeQuant) {
          return buildTerminalCard(node, 'class', AST.serializeAST(node));
        }
        return buildQuantifierLayout(node, context);
      }

      if (node.type === 'Sequence' || node.type === 'Literal') {
        const displayCards = AST.groupSequenceForDisplay(node);
        if (displayCards.length === 0) {
          return buildTerminalCard(node, 'empty', '(empty)');
        }
        if (displayCards.length === 1) {
          return buildDisplayItemLayout(displayCards[0], context);
        }
        return buildSequenceLayout(node, displayCards, context);
      }

      if (node.type === 'Alternation') {
        return buildAlternationLayout(node, context);
      }

      return buildDisplayItemLayout(node, context);
    }

    function buildDisplayItemLayout(item, ctx) {
      const context = ctx || { feedsExe: false, feedsFolder: false };
      if (item.type === 'DisplaySegment') {
        const label = AST.formatNodeDisplayText(item);
        return buildTerminalCard(item, classifySegmentKind(label, item, context), label);
      }
      if (item.type === 'Literal') {
        const label = AST.formatNodeDisplayText(item);
        return buildTerminalCard(item, classifySegmentKind(label, item, context), label);
      }
      if (item.type === 'Anchor') {
        return buildTerminalCard(item, 'anchor', AST.formatNodeDisplayText(item));
      }
      if (item.type === 'CharClass' || item.type === 'Escape') {
        return buildTerminalCard(item, 'class', AST.formatNodeDisplayText(item));
      }
      if (item.type === 'Dot') {
        return buildTerminalCard(item, 'wildcard', '. (1 char)');
      }
      return buildLayout(item, context);
    }

    function classifySegmentKind(label, item, ctx) {
      const context = ctx || {};
      if (/\\Device\\HarddiskVolume|\\Device\\Mup|[A-Za-z]:\\/i.test(label)) return 'rootpath';
      // Standalone path separator (`\` or `/` or `$\`) gets a compact divider badge rather than a wide Purple folder box!
      if (/^\$?[\\/]+$/.test(label)) return 'separator';
      if (/\.(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|scr|com|cpl)\b/i.test(label)) return 'executable';
      // Standalone factored extension like `.exe` or `.ps1`
      if (/^\.(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|scr|com|cpl)$/i.test(label.trim())) {
        return 'executable';
      }
      // Terminal card flowing directly into a factored `.exe` / `.ps1` extension -> Green executable!
      if (context.feedsExe && !/[\\/]$/.test(label)) {
        return 'executable';
      }
      // Folder name containing `\` (e.g. `Windows\`, `AcmeCorp\`) OR flowing directly into a `\` separator
      // (e.g. `System32`, `SysWOW64`, `WinSxS` inside `(System32|SysWOW64|WinSxS)?\`) -> Purple folder!
      if (/[\\/]/.test(label) || context.feedsFolder) {
        return 'folder';
      }
      return 'literal';
    }

    function isNodeTraced(item) {
      if (!item || tracedNodeIds.size === 0) return false;
      if (tracedNodeIds.has(item.id)) return true;
      if (item.sourceIds && item.sourceIds.some((id) => tracedNodeIds.has(id))) return true;
      return false;
    }

    function isNodeSelected(item) {
      if (!item || !selectedNodeId) return false;
      if (item.id === selectedNodeId) return true;
      if (item.sourceIds && item.sourceIds.includes(selectedNodeId)) return true;
      return false;
    }

    function isNodePreviewTarget(item) {
      if (!item || !previewTargetNodeId) return false;
      if (item.id === previewTargetNodeId) return true;
      if (item.sourceIds && item.sourceIds.includes(previewTargetNodeId)) return true;
      return false;
    }

    function buildTerminalCard(item, kind, text) {
      const displayStr = String(text || '');
      const truncated =
        displayStr.length > 54 ? displayStr.slice(0, 51) + '…' : displayStr;
      const minW = kind === 'separator' ? 28 : 54;
      const padW = kind === 'separator' ? 14 : 24;
      const boxW = Math.max(minW, Math.round(truncated.length * CHAR_WIDTH + padW));
      const boxH = NODE_HEIGHT;

      return {
        nodeId: item.id,
        width: boxW,
        height: boxH,
        midY: boxH / 2,
        isTraced: isNodeTraced(item),
        render(parentG, x, y) {
          const g = svgEl('g', {
            class: buildNodeClasses(item, kind, displayStr),
            transform: `translate(${x}, ${y})`,
            'data-node-id': item.id
          });

          if (displayStr.length > 54) {
            const title = svgEl('title');
            title.textContent = displayStr;
            g.appendChild(title);
          }

          const rect = svgEl('rect', {
            x: 0,
            y: 0,
            width: boxW,
            height: boxH,
            rx: kind === 'wildcard' || kind === 'anchor' ? 14 : 6,
            ry: kind === 'wildcard' || kind === 'anchor' ? 14 : 6,
            class: 'flow-node-rect'
          });
          g.appendChild(rect);

          const label = svgEl('text', {
            x: boxW / 2,
            y: boxH / 2 + 4.5,
            'text-anchor': 'middle',
            class: 'flow-node-text'
          });
          label.textContent = truncated;
          g.appendChild(label);

          g.addEventListener('click', (e) => {
            e.stopPropagation();
            if (cb.onSelectNode) cb.onSelectNode(item.id, e);
          });

          parentG.appendChild(g);
        }
      };
    }

    function buildNodeClasses(item, kind, displayStr) {
      const classes = ['flow-node-group', `kind-${kind}`];
      if (isNodeSelected(item)) classes.push('is-selected');
      if (isNodePreviewTarget(item)) classes.push('is-preview-target');
      if (isNodeTraced(item)) classes.push('is-traced');
      if (
        searchQuery &&
        displayStr.toLowerCase().includes(searchQuery.toLowerCase())
      ) {
        classes.push('is-search-hit');
      }
      return classes.join(' ');
    }

    function buildSequenceLayout(seqNode, displayCards, ctx) {
      const context = ctx || { feedsExe: false, feedsFolder: false };
      const childLayouts = displayCards.map((c, idx) => {
        const isLast = idx === displayCards.length - 1;
        const nextCard = !isLast ? displayCards[idx + 1] : null;
        const nextIsExeExt = nextCard && AST.isExecutableExtensionCard(nextCard);
        const nextIsFolderSep = nextCard && AST.isFolderFollowingCard(nextCard);
        return buildDisplayItemLayout(c, {
          feedsExe: (isLast && context.feedsExe) || !!nextIsExeExt,
          feedsFolder: (isLast && context.feedsFolder) || !!nextIsFolderSep
        });
      });
      let maxAbove = 0;
      let maxBelow = 0;
      let totalW = 0;

      childLayouts.forEach((cl, idx) => {
        maxAbove = Math.max(maxAbove, cl.midY);
        maxBelow = Math.max(maxBelow, cl.height - cl.midY);
        totalW += cl.width + (idx > 0 ? H_GAP : 0);
      });

      const height = maxAbove + maxBelow;
      const midY = maxAbove;
      const anyAllTraced =
        tracedNodeIds.has(seqNode.id) ||
        childLayouts.every((cl) => cl.isTraced);

      return {
        nodeId: seqNode.id,
        width: totalW,
        height,
        midY,
        isTraced: anyAllTraced,
        render(parentG, x, y) {
          let curX = x;
          const railY = y + midY;
          childLayouts.forEach((cl, idx) => {
            if (idx > 0) {
              const prevTraced = childLayouts[idx - 1].isTraced && cl.isTraced;
              parentG.appendChild(
                svgEl('line', {
                  x1: curX - H_GAP,
                  y1: railY,
                  x2: curX,
                  y2: railY,
                  class: 'flow-edge' + (prevTraced ? ' is-traced' : '')
                })
              );
            }
            cl.render(parentG, curX, railY - cl.midY);
            curX += cl.width + H_GAP;
          });
        }
      };
    }

    function buildQuantifierLayout(quantNode, ctx) {
      const inner = buildLayout(quantNode.body, ctx);
      const isOptional = quantNode.min === 0;
      const isRepeatable = quantNode.max > 1;
      const topPad = isOptional ? OPT_PAD_TOP : 6;
      const botPad = isRepeatable ? 18 : 4;
      const width = inner.width + OPT_PAD_X * 2;
      const height = topPad + inner.height + botPad;
      const midY = topPad + inner.midY;
      const traced = isNodeTraced(quantNode) || inner.isTraced;

      return {
        nodeId: quantNode.id,
        width,
        height,
        midY,
        isTraced: traced,
        render(parentG, x, y) {
          const railY = y + midY;
          const innerX = x + OPT_PAD_X;
          const innerY = y + topPad;

          // Entry & exit connectors into inner body
          parentG.appendChild(
            svgEl('line', {
              x1: x,
              y1: railY,
              x2: innerX,
              y2: railY,
              class: 'flow-edge' + (traced ? ' is-traced' : '')
            })
          );
          parentG.appendChild(
            svgEl('line', {
              x1: innerX + inner.width,
              y1: railY,
              x2: x + width,
              y2: railY,
              class: 'flow-edge' + (traced ? ' is-traced' : '')
            })
          );

          // Optional bypass arc over top
          if (isOptional) {
            const bypassY = y + 4;
            const d = `M ${x} ${railY} C ${x + 6} ${bypassY}, ${x + 12} ${bypassY}, ${x + OPT_PAD_X} ${bypassY} L ${x + width - OPT_PAD_X} ${bypassY} C ${x + width - 12} ${bypassY}, ${x + width - 6} ${bypassY}, ${x + width} ${railY}`;
            parentG.appendChild(
              svgEl('path', {
                d,
                class: 'flow-edge flow-edge-optional' + (traced ? ' is-traced' : '')
              })
            );
            const badge = svgEl('text', {
              x: x + width / 2,
              y: bypassY - 3,
              'text-anchor': 'middle',
              class: 'flow-quant-label'
            });
            badge.textContent = 'optional (' + quantNode.symbol + ')';
            parentG.appendChild(badge);
          }

          // Repeat loop arc underneath
          if (isRepeatable) {
            const loopY = y + height - 4;
            const d = `M ${innerX + inner.width} ${railY} C ${x + width - 4} ${railY}, ${x + width - 4} ${loopY}, ${innerX + inner.width} ${loopY} L ${innerX} ${loopY} C ${x + 4} ${loopY}, ${x + 4} ${railY}, ${innerX} ${railY}`;
            parentG.appendChild(
              svgEl('path', {
                d,
                class: 'flow-edge flow-edge-repeat' + (traced ? ' is-traced' : '')
              })
            );
            const rBadge = svgEl('text', {
              x: x + width / 2,
              y: loopY + 10,
              'text-anchor': 'middle',
              class: 'flow-quant-label'
            });
            rBadge.textContent = 'repeat (' + quantNode.symbol + ')';
            parentG.appendChild(rBadge);
          }

          inner.render(parentG, innerX, innerY);
        }
      };
    }

    function buildAlternationLayout(altNode, ctx) {
      const branches = altNode.branches || [];
      const isTarget =
        altNode.id === previewTargetNodeId || altNode.id === selectedNodeId;
      const isCollapsed = collapsedAltIds.has(altNode.id);

      // Check if eligible for collapse toggle (many branches)
      const canCollapse = branches.length > COLLAPSE_THRESHOLD;

      if (isCollapsed) {
        const sampleNames = branches
          .slice(0, 3)
          .map((b) => AST.formatNodeDisplayText(b).slice(0, 18))
          .join(' | ');
        const summary = `${branches.length} branches (${sampleNames} …) ▸`;
        const boxW = Math.max(180, Math.round(summary.length * CHAR_WIDTH + 34));
        const boxH = 38;
        const anyBranchTraced =
          tracedNodeIds.has(altNode.id) ||
          branches.some((b) => tracedNodeIds.has(b.id));

        return {
          nodeId: altNode.id,
          width: boxW,
          height: boxH,
          midY: boxH / 2,
          isTraced: anyBranchTraced,
          render(parentG, x, y) {
            const g = svgEl('g', {
              class:
                'flow-node-group kind-collapsed-alt' +
                (isTarget ? ' is-preview-target' : '') +
                (anyBranchTraced ? ' is-traced' : ''),
              transform: `translate(${x}, ${y})`
            });
            g.appendChild(
              svgEl('rect', {
                x: 0,
                y: 0,
                width: boxW,
                height: boxH,
                rx: 8,
                ry: 8,
                class: 'flow-node-rect'
              })
            );
            const txt = svgEl('text', {
              x: boxW / 2,
              y: boxH / 2 + 4.5,
              'text-anchor': 'middle',
              class: 'flow-node-text'
            });
            txt.textContent = summary;
            g.appendChild(txt);
            g.addEventListener('click', (e) => {
              e.stopPropagation();
              collapsedAltIds.delete(altNode.id);
              renderGraph(false);
            });
            parentG.appendChild(g);
          }
        };
      }

      const branchLayouts = branches.map((b) => buildLayout(b, ctx));
      let maxBranchW = 0;
      let totalH = 0;
      branchLayouts.forEach((bl, idx) => {
        maxBranchW = Math.max(maxBranchW, bl.width);
        totalH += bl.height + (idx > 0 ? V_GAP : 0);
      });

      const headerOffset = canCollapse ? 18 : 0;
      const totalHeight = totalH + headerOffset + (isTarget ? 12 : 0);
      const width = maxBranchW + ALT_PAD_X * 2;
      const midY = headerOffset + totalH / 2;
      const anyTraced = branchLayouts.some((bl) => bl.isTraced);

      return {
        nodeId: altNode.id,
        width,
        height: totalHeight,
        midY,
        isTraced: anyTraced,
        render(parentG, x, y) {
          const railY = y + midY;

          // Subtle container highlight when this Alternation is the selected or Smart-Add target node!
          if (altNode.id === previewTargetNodeId || altNode.id === selectedNodeId) {
            const cls =
              altNode.id === previewTargetNodeId
                ? 'flow-alt-highlight is-preview-target'
                : 'flow-alt-highlight is-selected';
            parentG.appendChild(
              svgEl('rect', {
                x: x + 4,
                y: y - 4,
                width: width - 8,
                height: totalHeight + 8,
                rx: 10,
                ry: 10,
                class: cls
              })
            );
          }

          // Optional collapse pill button for large lists (8+ items)
          if (canCollapse) {
            const pillG = svgEl('g', {
              class: 'flow-collapse-pill',
              transform: `translate(${x + ALT_PAD_X}, ${y})`
            });
            const pillW = 122;
            pillG.appendChild(
              svgEl('rect', {
                x: 0,
                y: -2,
                width: pillW,
                height: 16,
                rx: 8,
                ry: 8,
                class: 'flow-collapse-rect'
              })
            );
            const pillTxt = svgEl('text', {
              x: pillW / 2,
              y: 9,
              'text-anchor': 'middle',
              class: 'flow-collapse-text'
            });
            pillTxt.textContent = `▾ Collapse ${branches.length} items`;
            pillG.appendChild(pillTxt);
            pillG.addEventListener('click', (e) => {
              e.stopPropagation();
              collapsedAltIds.add(altNode.id);
              renderGraph(false);
            });
            parentG.appendChild(pillG);
          }

          let curY = y + headerOffset;
          branchLayouts.forEach((bl, idx) => {
            const bNode = branches[idx];
            const bTraced = bl.isTraced || tracedNodeIds.has(bNode.id);
            const bRailY = curY + bl.midY;
            const childX = x + ALT_PAD_X;
            const childEndX = childX + bl.width;
            const rightJoinX = x + width;

            // Smooth cubic bezier left fork: (x, railY) -> (childX, bRailY)
            const leftD = `M ${x} ${railY} C ${x + ALT_PAD_X * 0.55} ${railY}, ${x + ALT_PAD_X * 0.45} ${bRailY}, ${childX} ${bRailY}`;
            parentG.appendChild(
              svgEl('path', {
                d: leftD,
                class: 'flow-edge' + (bTraced ? ' is-traced' : '')
              })
            );

            // Render branch content
            bl.render(parentG, childX, curY);

            // Horizontal extension line to align shorter branches before right join
            if (childEndX < rightJoinX - ALT_PAD_X) {
              parentG.appendChild(
                svgEl('line', {
                  x1: childEndX,
                  y1: bRailY,
                  x2: rightJoinX - ALT_PAD_X,
                  y2: bRailY,
                  class: 'flow-edge' + (bTraced ? ' is-traced' : '')
                })
              );
            }

            // Smooth cubic bezier right join: (rightJoinX - ALT_PAD_X, bRailY) -> (rightJoinX, railY)
            const joinStartX = Math.max(childEndX, rightJoinX - ALT_PAD_X);
            const rightD = `M ${joinStartX} ${bRailY} C ${rightJoinX - ALT_PAD_X * 0.45} ${bRailY}, ${rightJoinX - ALT_PAD_X * 0.55} ${railY}, ${rightJoinX} ${railY}`;
            parentG.appendChild(
              svgEl('path', {
                d: rightD,
                class: 'flow-edge' + (bTraced ? ' is-traced' : '')
              })
            );

            curY += bl.height + V_GAP;
          });
        }
      };
    }

    function renderGraph(autoFit) {
      viewport.innerHTML = '';
      if (!currentAst) return;

      const rootLayout = buildLayout(currentAst);
      const startX = 44;
      const startY = 20;
      const railY = startY + rootLayout.midY;

      // Start & End terminal circles (Railroad diagram terminals)
      const rootTraced = tracedNodeIds.size > 0;
      viewport.appendChild(
        svgEl('circle', {
          cx: 16,
          cy: railY,
          r: 6,
          class: 'flow-terminal-dot' + (rootTraced ? ' is-traced' : '')
        })
      );
      viewport.appendChild(
        svgEl('line', {
          x1: 22,
          y1: railY,
          x2: startX,
          y2: railY,
          class: 'flow-edge' + (rootTraced ? ' is-traced' : '')
        })
      );

      rootLayout.render(viewport, startX, startY);

      const endLineStart = startX + rootLayout.width;
      viewport.appendChild(
        svgEl('line', {
          x1: endLineStart,
          y1: railY,
          x2: endLineStart + 22,
          y2: railY,
          class: 'flow-edge' + (rootTraced ? ' is-traced' : '')
        })
      );
      viewport.appendChild(
        svgEl('circle', {
          cx: endLineStart + 28,
          cy: railY,
          r: 6,
          class: 'flow-terminal-dot is-end' + (rootTraced ? ' is-traced' : '')
        })
      );

      lastGraphWidth = endLineStart + 56;
      lastGraphHeight = rootLayout.height + 40;

      if (autoFit) {
        fitToScreen();
      } else {
        applyTransform();
      }
    }

    function fitToScreen() {
      const rect = containerEl.getBoundingClientRect();
      const availW = Math.max(320, rect.width - 36);
      const availH = Math.max(240, rect.height - 36);
      const scaleX = availW / Math.max(100, lastGraphWidth);
      const scaleY = availH / Math.max(80, lastGraphHeight);
      scale = Math.min(1.15, Math.max(0.22, Math.min(scaleX, scaleY)));
      panX = Math.max(18, (rect.width - lastGraphWidth * scale) / 2);
      panY = Math.max(18, (rect.height - lastGraphHeight * scale) / 2);
      applyTransform();
    }

    function zoomBy(factor) {
      const rect = containerEl.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const newScale = Math.min(2.6, Math.max(0.18, scale * factor));
      panX = cx - ((cx - panX) / scale) * newScale;
      panY = cy - ((cy - panY) / scale) * newScale;
      scale = newScale;
      applyTransform();
    }

    function collapseAllLargeLists(shouldCollapse) {
      collapsedAltIds.clear();
      if (shouldCollapse && currentAst) {
        (function walk(n) {
          if (!n) return;
          if (n.type === 'Alternation' && n.branches.length > COLLAPSE_THRESHOLD) {
            collapsedAltIds.add(n.id);
          }
          if (n.type === 'Group' || n.type === 'Quantifier') walk(n.body);
          else if (n.type === 'Sequence') n.elements.forEach(walk);
          else if (n.type === 'Alternation') n.branches.forEach(walk);
        })(currentAst);
      }
      renderGraph(true);
    }

    return {
      setAST(ast, autoFit) {
        currentAst = ast;
        renderGraph(!!autoFit);
      },
      setSelectedNode(nodeId) {
        selectedNodeId = nodeId;
        renderGraph(false);
      },
      setPreviewTargetNode(nodeId) {
        previewTargetNodeId = nodeId;
        renderGraph(false);
      },
      setTracedNodes(idArray) {
        tracedNodeIds = new Set(idArray || []);
        renderGraph(false);
      },
      setSearchQuery(q) {
        searchQuery = q || '';
        renderGraph(false);
      },
      fitToScreen,
      zoomIn: () => zoomBy(1.2),
      zoomOut: () => zoomBy(0.83),
      collapseAllLargeLists,
      exportSVG() {
        const clone = svg.cloneNode(true);
        const vp = clone.querySelector('.flow-viewport');
        if (vp) vp.setAttribute('transform', 'translate(16, 16) scale(1)');
        clone.setAttribute('width', String(lastGraphWidth + 32));
        clone.setAttribute('height', String(lastGraphHeight + 32));
        clone.setAttribute('viewBox', `0 0 ${lastGraphWidth + 32} ${lastGraphHeight + 32}`);
        return new XMLSerializer().serializeToString(clone);
      }
    };
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        el.setAttribute(k, String(attrs[k]));
      }
    }
    return el;
  }

  RegexApp.FlowView = {
    createFlowGraphView
  };
})();
