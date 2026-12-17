/* ==========================================================================
 * RegexApp - Smart Branch Merger
 * Routes new normalized paths/commands or regex fragments into the deepest
 * matching branch of an existing pattern (including matching inside existing
 * alternation groups like `(System32|SysWOW64|WinSxS)?`, `.*` subfolder
 * wildcards, and suffix-factored groups like `(a|b)\.exe`!).
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;
  const Nodes = AST.Nodes;
  const Simplifier = RegexApp.Simplifier;

  /**
   * Checks if a pattern token at `pIdx` matches `inTokens` starting at `iIdx`.
   */
  function matchPatternStep(patTokens, pIdx, inTokens, iIdx, caseInsensitive) {
    if (pIdx >= patTokens.length) return null;
    const pTok = patTokens[pIdx];

    if (iIdx < inTokens.length) {
      const iTok = inTokens[iIdx];

      // 1. Direct token structural equality
      if (tokensEqual(pTok, iTok, caseInsensitive)) {
        return { pAdvance: 1, iAdvance: 1, matchedVia: 'exact' };
      }

      // 2. `\s+` or `\s` in pattern matches literal whitespace `' '` in input
      if (isWhitespaceQuantOrEscape(pTok) && iTok.type === 'Literal' && /^\s+$/.test(iTok.value)) {
        return { pAdvance: 1, iAdvance: 1, matchedVia: 'whitespace' };
      }

      // 3. Group (or Optional Group `(A|B|C)?`) matching ONE OF its alternation branches as a unit
      // Note: only used for atomic folder choice groups like `(System32|SysWOW64|WinSxS)?` when
      // matching a fixed segment in a larger sequence!
      const altInfo = extractGroupAlternation(pTok);
      if (altInfo && altInfo.optional) {
        for (const branch of altInfo.branches) {
          const bToks = Simplifier.splitIntoFactorTokens(branch);
          if (bToks.length > 0 && sliceMatches(bToks, inTokens, iIdx, caseInsensitive)) {
            return {
              pAdvance: 1,
              iAdvance: bToks.length,
              matchedVia: 'groupBranch',
              branchMatched: AST.serializeAST(branch)
            };
          }
        }
      }

      // 4. Optional single sequence group e.g. `(\.lan)?` or `(\s+\(x86\))?` matching input slice
      if (pTok.type === 'Quantifier' && pTok.min === 0 && pTok.body && !altInfo) {
        const bodyToks = Simplifier.splitIntoFactorTokens(unwrapSimpleGroup(pTok.body));
        if (bodyToks.length > 0 && sliceMatches(bodyToks, inTokens, iIdx, caseInsensitive)) {
          return { pAdvance: 1, iAdvance: bodyToks.length, matchedVia: 'optionalPresent' };
        }
      }
    }

    // 5. Optional pattern token (`min === 0`, e.g. `(System32|SysWOW64|WinSxS)?` or `(\.lan)?` or `(\s+\(x86\))?`)
    // can also match 0 input tokens!
    if (pTok.type === 'Quantifier' && pTok.min === 0 && !isDotStar(pTok)) {
      return { pAdvance: 1, iAdvance: 0, matchedVia: 'optionalSkipped' };
    }

    return null;
  }

  function unwrapSimpleGroup(node) {
    if (node && node.type === 'Group' && (node.kind === 'capturing' || node.kind === 'noncapturing')) {
      return node.body;
    }
    return node;
  }

  function extractGroupAlternation(node) {
    if (!node) return null;
    let target = node;
    let optional = false;
    if (target.type === 'Quantifier' && (target.symbol === '?' || target.min === 0)) {
      optional = true;
      target = target.body;
    }
    if (target && target.type === 'Group' && target.body && target.body.type === 'Alternation') {
      return { groupNode: node, altNode: target.body, branches: target.body.branches, optional };
    }
    if (target && target.type === 'Alternation') {
      return { groupNode: node, altNode: target, branches: target.branches, optional };
    }
    return null;
  }

  function tokensEqual(a, b, caseInsensitive) {
    const sa = AST.serializeAST(a, { forceNonCapturingGroups: true });
    const sb = AST.serializeAST(b, { forceNonCapturingGroups: true });
    return caseInsensitive ? sa.toLowerCase() === sb.toLowerCase() : sa === sb;
  }

  function sliceMatches(subToks, inTokens, startIdx, caseInsensitive) {
    if (startIdx + subToks.length > inTokens.length) return false;
    for (let k = 0; k < subToks.length; k++) {
      const p = subToks[k];
      const inp = inTokens[startIdx + k];
      if (tokensEqual(p, inp, caseInsensitive)) continue;
      if (isWhitespaceQuantOrEscape(p) && inp.type === 'Literal' && /^\s+$/.test(inp.value)) continue;
      return false;
    }
    return true;
  }

  function isWhitespaceQuantOrEscape(node) {
    if (!node) return false;
    if (node.type === 'Escape' && node.code === 's') return true;
    if (
      node.type === 'Quantifier' &&
      node.body &&
      node.body.type === 'Escape' &&
      node.body.code === 's'
    ) {
      return true;
    }
    return false;
  }

  function isDotStar(node) {
    return (
      node &&
      node.type === 'Quantifier' &&
      (node.symbol === '*' || node.symbol === '+') &&
      node.body &&
      node.body.type === 'Dot'
    );
  }

  function locateMainHub(rootAst) {
    if (!rootAst) return { hubNode: null, innerNode: null };
    if (rootAst.type === 'Group' && rootAst.body) {
      return { hubNode: rootAst, innerNode: rootAst.body };
    }
    if (rootAst.type === 'Alternation') {
      return { hubNode: rootAst, innerNode: rootAst };
    }
    if (rootAst.type === 'Sequence') {
      const els = rootAst.elements;
      for (let i = 0; i < els.length; i++) {
        if (els[i].type === 'Group' && els[i].body && els[i].body.type === 'Alternation') {
          const allOthersAreWrappers = els.every((other, idx) => {
            if (idx === i) return true;
            if (other.type === 'Anchor' || other.type === 'Dot' || isDotStar(other)) return true;
            if (other.type === 'Group' && other.kind === 'inlineFlag') return true;
            return false;
          });
          if (allOthersAreWrappers) {
            return { hubNode: els[i], innerNode: els[i].body };
          }
        }
      }
    }
    return { hubNode: rootAst, innerNode: rootAst };
  }

  /**
   * Computes ranked merge candidates for `newItemRegex` inside `rootAst`.
   * Tracks `inEnd` (exclusive end index into `inTokens`) as well as `inStart`,
   * so suffix-factored groups like `\\Device\\(HarddiskVolume... | Mup...)\.exe`
   * match and strip the shared `\.exe` suffix cleanly when descending!
   */
  function planSmartMerge(rootAst, newItemRegex, options) {
    const opts = Object.assign(
      {
        caseInsensitive: true,
        preferNonCapturing: false
      },
      options || {}
    );

    const parsedNew = AST.parseRegex(newItemRegex);
    const newItemAst = parsedNew.ast;
    const inTokens = Simplifier.splitIntoFactorTokens(newItemAst);

    if (!rootAst || (rootAst.type === 'Sequence' && rootAst.elements.length === 0)) {
      return {
        newItemAst,
        alreadyCovered: false,
        candidates: [
          {
            id: 'init',
            targetNodeId: null,
            strategy: 'replace_empty',
            score: 100,
            label: 'Initialize empty pattern with this item',
            previewSnippet: newItemRegex,
            apply: () => AST.cloneAST(newItemAst)
          }
        ]
      };
    }

    let alreadyCovered = false;
    try {
      const existingRaw = AST.serializeAST(rootAst).replace(/^\(\?i\)/, '');
      const re = new RegExp('^(?:' + existingRaw + ')$', opts.caseInsensitive ? 'i' : '');
      const sample = extractPlainSample(newItemAst);
      if (sample && re.test(sample)) {
        alreadyCovered = true;
      }
    } catch (_) {
      // ignore non-JS regex constructs
    }

    const candidates = [];

    // Recursive AST explorer tracking slice `inTokens[inStart ... inEnd)`
    function explore(node, inStart, inEnd, depthScore) {
      if (!node || inStart > inEnd) return;

      if (node.type === 'Group' && node.body) {
        explore(node.body, inStart, inEnd, depthScore);
        return;
      }

      if (node.type === 'Alternation') {
        for (const branch of node.branches) {
          exploreBranch(branch, inStart, inEnd, depthScore);
        }

        // If we already matched at least one meaningful prefix/suffix token to reach this Alternation,
        // offer adding the remaining slice `inTokens[inStart ... inEnd)` directly as a sibling here!
        const consumedOutside = inStart + (inTokens.length - inEnd);
        if (consumedOutside > 0 && inStart < inEnd) {
          const remToks = inTokens.slice(inStart, inEnd);
          const remAst = AST.buildSequenceFromTokens(remToks.map((t) => AST.cloneAST(t)));
          const remStr = AST.serializeAST(remAst);
          candidates.push({
            id: 'alt_' + node.id,
            targetNodeId: node.id,
            strategy: 'deep_alternation',
            score: depthScore + consumedOutside * 12,
            label: `Add "${remStr}" as a branch inside existing group (${node.branches.length} siblings)`,
            previewSnippet: remStr,
            apply: () => {
              const clonedRoot = AST.cloneAST(rootAst, true);
              return AST.addSiblingBranchAtNode(
                clonedRoot,
                node.id,
                remAst,
                opts.preferNonCapturing
              );
            }
          });
        }
        return;
      }

      if (node.type === 'Sequence') {
        exploreBranch(node, inStart, inEnd, depthScore);
      }
    }

    function exploreBranch(branch, inStart, inEnd, depthScore) {
      if (branch.type === 'Group' && branch.body) {
        exploreBranch(branch.body, inStart, inEnd, depthScore);
        return;
      }

      const bTokens = Simplifier.splitIntoFactorTokens(branch);
      const activeInTokens = inTokens.slice(0, inEnd);
      let pIdx = 0;
      let iIdx = inStart;
      const matchedGroups = [];

      // Advance across matching leading tokens
      while (pIdx < bTokens.length) {
        const step = matchPatternStep(bTokens, pIdx, activeInTokens, iIdx, opts.caseInsensitive);
        if (!step) break;
        if (step.branchMatched) matchedGroups.push(step.branchMatched);
        pIdx += step.pAdvance;
        iIdx += step.iAdvance;
      }

      const consumedHere = iIdx - inStart;

      // Check if `bTokens[pIdx]` is a non-optional Group(Alternation) (possibly followed by a shared suffix like `\.exe`!)
      // Note: Even if `consumedHere === 0` (e.g. a top-level Sequence `(A|B)\.exe`), we should check suffix & descend!
      if (pIdx < bTokens.length) {
        const nextTok = bTokens[pIdx];
        const altInfo = extractGroupAlternation(nextTok);
        if (altInfo && !altInfo.optional) {
          const trailingToks = bTokens.slice(pIdx + 1);
          // Verify that `inTokens[iIdx ... inEnd)` ends with `trailingToks`!
          const suffixMatchLen = matchTrailingSuffix(
            trailingToks,
            inTokens,
            iIdx,
            inEnd,
            opts.caseInsensitive
          );
          if (suffixMatchLen !== -1) {
            const realAlt = findMatchingSubnode(branch, altInfo.altNode);
            if (realAlt) {
              const newInEnd = inEnd - suffixMatchLen;
              explore(
                realAlt,
                iIdx,
                newInEnd,
                depthScore + (consumedHere + suffixMatchLen) * 12
              );
            }
          }
        }
      }

      if (consumedHere <= 0) return;

      // Check Wildcard Subfolder + Leaf Alternation!
      // e.g. `Windows\(System32|SysWOW64|WinSxS)?\.*(sessinit\.exe|termbox\.exe)`
      // OR suffix-factored `Windows\(System32|SysWOW64|WinSxS)?\.*(sessinit|termbox)` (where `.exe` was already stripped via `inEnd`!)
      // OR `NebulaSuite\.*\(nebulashell\.exe|SessionGuard\.exe)`
      if (pIdx < bTokens.length && iIdx < inEnd) {
        const wildcardTail = inspectWildcardLeafGroup(branch, bTokens, pIdx);
        if (wildcardTail) {
          // Verify any trailing suffix after the leaf group in THIS branch (e.g. `(sessinit|termbox)\.exe`) matches `inTokens[...inEnd)`
          const tailSuffixLen = matchTrailingSuffix(
            wildcardTail.trailingSuffixToks,
            inTokens,
            iIdx,
            inEnd,
            opts.caseInsensitive
          );
          if (tailSuffixLen !== -1) {
            const effectiveEnd = inEnd - tailSuffixLen;
            const leafTokens = extractLeafFilenameTokens(inTokens, iIdx, effectiveEnd);
            if (leafTokens && leafTokens.length > 0) {
              const leafAst = AST.buildSequenceFromTokens(
                leafTokens.map((t) => AST.cloneAST(t))
              );
              const leafStr = AST.serializeAST(leafAst);
              const folderNote = matchedGroups.length
                ? ` (matched folder: ${matchedGroups.join(' / ')})`
                : '';
              const totalConsumed = iIdx + (inTokens.length - effectiveEnd);
              candidates.push({
                id: 'wildleaf_' + wildcardTail.realAltNode.id,
                targetNodeId: wildcardTail.realAltNode.id,
                strategy: 'wildcard_leaf_list',
                score: depthScore + totalConsumed * 16 + 45,
                label: `Add "${leafStr}" to wildcard leaf list${folderNote}`,
                previewSnippet: leafStr,
                apply: () => {
                  const clonedRoot = AST.cloneAST(rootAst, true);
                  return AST.addSiblingBranchAtNode(
                    clonedRoot,
                    wildcardTail.realAltNode.id,
                    leafAst,
                    opts.preferNonCapturing
                  );
                }
              });
            }
          }
        }
      }

      // Check Partial Shared Prefix Split with an existing branch (ONLY when at least 1 real word/folder token
      // beyond a bare separator matched AND the divergence point isn't mid-folder before an optional qualifier like `corpnet` vs `corpnet(\.internal)?\opsadmin$`!)
      const sharedTokens = bTokens.slice(0, pIdx);
      const meaningfulWordTokens = sharedTokens.filter(
        (t) => !(t.type === 'Literal' && /^([\\/]+|\s+)$/.test(t.value || ''))
      );
      // Require shared prefix to end cleanly on a path/space separator (or after a full path segment) so we don't split `corpnet.internal\depot` into `corpnet(\.internal\depot|...)` awkwardly when `Mup\corpnet` is the parent
      const endsAtCleanBoundary =
        sharedTokens.length > 0 &&
        sharedTokens[sharedTokens.length - 1].type === 'Literal' &&
        /[\\/\s]$/.test(sharedTokens[sharedTokens.length - 1].value || '');

      if (
        meaningfulWordTokens.length >= 1 &&
        endsAtCleanBoundary &&
        pIdx < bTokens.length &&
        iIdx < inEnd
      ) {
        const branchRemToks = bTokens.slice(pIdx);
        const inputRemToks = inTokens.slice(iIdx, inEnd);
        if (branchRemToks.length > 0 && inputRemToks.length > 0) {
          const sharedPrefixAst = AST.buildSequenceFromTokens(
            sharedTokens.map((t) => AST.cloneAST(t))
          );
          const branchRemAst = AST.buildSequenceFromTokens(
            branchRemToks.map((t) => AST.cloneAST(t))
          );
          const inputRemAst = AST.buildSequenceFromTokens(
            inputRemToks.map((t) => AST.cloneAST(t))
          );
          const prefixDisplay = AST.serializeAST(sharedPrefixAst);

          candidates.push({
            id: 'split_' + branch.id,
            targetNodeId: branch.id,
            strategy: 'split_shared_prefix',
            score: depthScore + iIdx * 11,
            label: `Factor under shared prefix "${prefixDisplay}" alongside "${AST.serializeAST(branchRemAst).slice(0, 38)}"`,
            previewSnippet: AST.serializeAST(inputRemAst),
            apply: () => {
              const clonedRoot = AST.cloneAST(rootAst, true);
              let existingBranches = [branchRemAst];
              if (
                branchRemAst.type === 'Group' &&
                branchRemAst.body &&
                branchRemAst.body.type === 'Alternation'
              ) {
                existingBranches = branchRemAst.body.branches;
              }
              const mergedAlt = Nodes.alternation([...existingBranches, inputRemAst]);
              const grp = Nodes.group(
                mergedAlt,
                opts.preferNonCapturing ? 'noncapturing' : 'capturing'
              );
              const replacement = AST.buildSequenceFromTokens([
                ...AST.flattenSequenceElements(sharedPrefixAst),
                grp
              ]);
              return AST.replaceNodeById(clonedRoot, branch.id, replacement);
            }
          });
        }
      }
    }

    const hub = locateMainHub(rootAst);
    explore(hub.innerNode, 0, inTokens.length, 10);

    // Fallback: top-level branch inside main hub
    const hubTargetId = hub.innerNode ? hub.innerNode.id : rootAst.id;
    candidates.push({
      id: 'top_hub',
      targetNodeId: hubTargetId,
      strategy: 'hub_append',
      score: 5,
      label: 'Add as new top-level branch in main pattern group',
      previewSnippet: newItemRegex,
      apply: () => {
        const clonedRoot = AST.cloneAST(rootAst, true);
        return AST.addSiblingBranchAtNode(
          clonedRoot,
          hubTargetId,
          AST.cloneAST(newItemAst),
          opts.preferNonCapturing
        );
      }
    });

    candidates.sort((a, b) => b.score - a.score);
    const uniqueCandidates = [];
    const seenKeys = new Set();
    for (const c of candidates) {
      const k = c.strategy + ':' + c.targetNodeId;
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        uniqueCandidates.push(c);
      }
    }

    return {
      newItemAst,
      alreadyCovered,
      candidates: uniqueCandidates
    };
  }

  // Verifies that `inTokens[inStart ... inEnd)` ends with `trailingToks`.
  // Returns number of input tokens matched by `trailingToks`, or -1 if it does not match!
  function matchTrailingSuffix(trailingToks, inTokens, inStart, inEnd, caseInsensitive) {
    if (!trailingToks || trailingToks.length === 0) return 0;
    const len = trailingToks.length;
    if (inEnd - inStart < len) return -1;
    const startPos = inEnd - len;
    for (let k = 0; k < len; k++) {
      if (!tokensEqual(trailingToks[k], inTokens[startPos + k], caseInsensitive)) {
        return -1;
      }
    }
    return len;
  }

  function inspectWildcardLeafGroup(branchAst, bTokens, pIdx) {
    let k = pIdx;
    if (k < bTokens.length && bTokens[k].type === 'Literal' && /^[\\/]+$/.test(bTokens[k].value)) {
      k++;
    }
    if (k >= bTokens.length || !isDotStar(bTokens[k])) return null;
    k++;
    if (k < bTokens.length && bTokens[k].type === 'Literal' && /^[\\/]+$/.test(bTokens[k].value)) {
      k++;
    }
    if (k >= bTokens.length) return null;
    const altInfo = extractGroupAlternation(bTokens[k]);
    if (!altInfo) return null;

    const realAltNode = findMatchingSubnode(branchAst, altInfo.altNode);
    if (!realAltNode) return null;

    const trailingSuffixToks = bTokens.slice(k + 1);
    return {
      realAltNode,
      trailingSuffixToks
    };
  }

  function extractLeafFilenameTokens(inTokens, startIdx, endIdx) {
    let lastSep = startIdx - 1;
    for (let i = startIdx; i < endIdx; i++) {
      if (inTokens[i].type === 'Literal' && /[\\/]/.test(inTokens[i].value)) {
        lastSep = i;
      }
    }
    const slice = inTokens.slice(lastSep + 1, endIdx);
    return slice.length > 0 ? slice : null;
  }

  function findMatchingSubnode(rootBranch, clonedAltNode) {
    const targetSerial = AST.serializeAST(clonedAltNode);
    let found = null;
    function walk(n) {
      if (!n || found) return;
      if (n.type === 'Alternation' && AST.serializeAST(n) === targetSerial) {
        found = n;
        return;
      }
      if (n.type === 'Group' || n.type === 'Quantifier') walk(n.body);
      else if (n.type === 'Sequence') n.elements.forEach(walk);
      else if (n.type === 'Alternation') n.branches.forEach(walk);
    }
    walk(rootBranch);
    return found;
  }

  function extractPlainSample(node) {
    if (!node) return '';
    if (node.type === 'Literal') return node.value;
    if (node.type === 'CharClass' && !node.negated) {
      const m = node.inner.match(/[1-9a-zA-Z]/);
      return m ? m[0] : '1';
    }
    if (node.type === 'Escape' && node.code === 's') return ' ';
    if (node.type === 'Quantifier') {
      if (node.min === 0) return '';
      const inner = extractPlainSample(node.body);
      return inner !== null ? inner.repeat(node.min) : null;
    }
    if (node.type === 'Group' && node.body) return extractPlainSample(node.body);
    if (node.type === 'Sequence') {
      let s = '';
      for (const el of node.elements) {
        const sub = extractPlainSample(el);
        if (sub === null) return null;
        s += sub;
      }
      return s;
    }
    return null;
  }

  RegexApp.Merger = {
    planSmartMerge,
    locateMainHub
  };
})();
