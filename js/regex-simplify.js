/* ==========================================================================
 * RegexApp - Readable Segment-Aware Pattern Simplifier
 * Factors shared path segments, command prefixes, and clean extension/token
 * suffixes WITHOUT breaking words into unreadable character tries.
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;
  const Nodes = AST.Nodes;

  /**
   * Splits a node into "readable boundary tokens" for prefix/suffix factoring:
   * - Literal strings are split cleanly at path separators (`\`, `/`), whitespace (` `),
   *   and extension/method dot boundaries (`.exe`, `.ps1`, `.dll`, `.ToLower()`, `.internal`, etc.)
   *   while NEVER splitting inside an alphanumeric word!
   * - Non-literal AST nodes (CharClass, Quantifier, Group, Escape, Dot) remain intact atomic tokens.
   */
  function splitIntoFactorTokens(node) {
    const flat = AST.flattenSequenceElements(node);
    const tokens = [];

    for (const el of flat) {
      if (el.type === 'Literal') {
        tokens.push(...splitLiteralReadableBoundaries(el.value));
      } else {
        tokens.push(AST.cloneAST(el));
      }
    }
    return tokens;
  }

  function splitLiteralReadableBoundaries(val) {
    if (!val) return [];
    const out = [];
    let i = 0;

    while (i < val.length) {
      // 1. Leading UNC `\\` or single separator `\` or `/`
      if (val[i] === '\\' || val[i] === '/') {
        let j = i;
        while (j < val.length && (val[j] === '\\' || val[j] === '/')) j++;
        const slice = val.slice(i, j);
        out.push(Nodes.literal(slice));
        i = j;
        continue;
      }

      // 2. Whitespace run
      if (val[i] === ' ' || val[i] === '\t') {
        let j = i;
        while (j < val.length && (val[j] === ' ' || val[j] === '\t')) j++;
        const slice = val.slice(i, j);
        out.push(Nodes.literal(slice));
        i = j;
        continue;
      }

      // 3. Dot suffix/method boundary like `.exe`, `.ps1`, `.ToLower()`, `.Hostname`, `.lan`
      // Only treat `.` as a clean boundary when followed by identifier chars (and optional `()`)
      if (val[i] === '.' && i > 0) {
        let j = i + 1;
        while (
          j < val.length &&
          val[j] !== '\\' &&
          val[j] !== '/' &&
          val[j] !== ' ' &&
          val[j] !== '.'
        ) {
          j++;
        }
        const slice = val.slice(i, j);
        out.push(Nodes.literal(slice));
        i = j;
        continue;
      }

      // 4. Word / segment chunk up to next `\`, `/`, space, or `.` boundary
      let j = i + 1;
      while (
        j < val.length &&
        val[j] !== '\\' &&
        val[j] !== '/' &&
        val[j] !== ' ' &&
        val[j] !== '\t' &&
        val[j] !== '.'
      ) {
        j++;
      }
      const slice = val.slice(i, j);
      out.push(Nodes.literal(slice));
      i = j;
    }

    return out;
  }

  // Canonical key for comparing two AST tokens for structural equality
  // Treats `(foo)` and `(?:foo)` equivalently when normalized
  function tokenKey(tok, caseInsensitive) {
    const s = AST.serializeAST(tok, { forceNonCapturingGroups: true });
    return caseInsensitive ? s.toLowerCase() : s;
  }

  /**
   * Main entry point to simplify an AST cleanly.
   * options:
   *   factorPrefixes: true         // Factor shared leading path/command segments
   *   factorSuffixes: true         // Factor shared trailing extensions/tokens (.exe, .ToLower())
   *   deduplicate: true            // Remove duplicate branches
   *   flattenGroups: true          // Unwrap redundant nested single-child groups ((a|b)) -> (a|b)
   *   fixDotDotStar: false         // Replace `..*` with `.*` when requested
   *   preferNonCapturing: false    // Emit (?:...) vs (...) for newly created groups
   *   caseInsensitiveKeys: false   // Match prefixes case-insensitively when grouping
   */
  function simplifyAST(rootAst, options) {
    const opts = Object.assign(
      {
        factorPrefixes: true,
        factorSuffixes: true,
        deduplicate: true,
        flattenGroups: true,
        fixDotDotStar: false,
        preferNonCapturing: false,
        caseInsensitiveKeys: false
      },
      options || {}
    );

    const changes = [];
    let current = AST.cloneAST(rootAst);

    // Run iterative passes until fixed-point (max 5 passes) so multi-level factoring settles cleanly
    for (let pass = 0; pass < 5; pass++) {
      const beforeStr = AST.serializeAST(current);
      current = simplifyNode(current, opts, changes, null);
      const afterStr = AST.serializeAST(current);
      if (afterStr === beforeStr) break;
    }

    return {
      ast: current,
      changes: deduplicateChangeMessages(changes)
    };
  }

  function deduplicateChangeMessages(list) {
    const seen = new Set();
    const out = [];
    for (const msg of list) {
      if (!seen.has(msg)) {
        seen.add(msg);
        out.push(msg);
      }
    }
    return out;
  }

  function makeGroup(body, opts) {
    return Nodes.group(body, opts.preferNonCapturing ? 'noncapturing' : 'capturing');
  }

  function simplifyNode(node, opts, changes, parentType) {
    if (!node) return node;

    if (node.type === 'Quantifier') {
      const simpBody = simplifyNode(node.body, opts, changes, 'Quantifier');
      // Unwrap unnecessary group around single atomic token inside quantifier: `(\s)+` -> `\s+`, `(.*)?` etc.
      let cleanBody = simpBody;
      if (
        opts.flattenGroups &&
        cleanBody.type === 'Group' &&
        (cleanBody.kind === 'capturing' || cleanBody.kind === 'noncapturing') &&
        cleanBody.body &&
        isSingleAtom(cleanBody.body)
      ) {
        cleanBody = cleanBody.body;
      }
      return Object.assign({}, node, { body: cleanBody });
    }

    if (node.type === 'Group') {
      if (node.kind === 'inlineFlag') return node;
      const simpBody = simplifyNode(node.body, opts, changes, 'Group');

      // Unwrap double group `((a|b))` -> `(a|b)`
      if (
        opts.flattenGroups &&
        (node.kind === 'capturing' || node.kind === 'noncapturing') &&
        simpBody &&
        simpBody.type === 'Group' &&
        (simpBody.kind === 'capturing' || simpBody.kind === 'noncapturing')
      ) {
        changes.push('Unwrapped redundant nested parentheses ((...))');
        return simpBody;
      }

      // Unwrap single literal/atom group inside Sequence or Alternation: `(foo)` -> `foo`
      // (Keep top-level outer group if parentType === null only if it's an alternation, otherwise safe to unwrap single literal)
      if (
        opts.flattenGroups &&
        (node.kind === 'capturing' || node.kind === 'noncapturing') &&
        simpBody &&
        simpBody.type !== 'Alternation' &&
        parentType !== 'Quantifier'
      ) {
        return simpBody;
      }

      return Object.assign({}, node, { body: simpBody });
    }

    if (node.type === 'Sequence') {
      let els = AST.flattenSequenceElements(node).map((el) =>
        simplifyNode(el, opts, changes, 'Sequence')
      );
      els = AST.flattenSequenceElements(Nodes.sequence(els));

      // Optional `..*` -> `.*` cleanup
      if (opts.fixDotDotStar) {
        const cleaned = [];
        for (let i = 0; i < els.length; i++) {
          if (
            i + 1 < els.length &&
            els[i].type === 'Dot' &&
            els[i + 1].type === 'Quantifier' &&
            els[i + 1].body &&
            els[i + 1].body.type === 'Dot' &&
            els[i + 1].symbol === '*'
          ) {
            changes.push('Simplified "..*" into ".*"');
            cleaned.push(els[i + 1]);
            i++;
          } else {
            cleaned.push(els[i]);
          }
        }
        els = cleaned;
      }

      // Collapse adjacent `.*.*` -> `.*`
      const collapsedWildcards = [];
      for (let i = 0; i < els.length; i++) {
        const prev = collapsedWildcards[collapsedWildcards.length - 1];
        if (isDotStar(prev) && isDotStar(els[i])) {
          changes.push('Collapsed consecutive ".*.*" wildcards');
          continue;
        }
        collapsedWildcards.push(els[i]);
      }

      const merged = AST.coalesceLiteralsInSequence(collapsedWildcards);

      // Auto-heal awkward mid-folder splits like `test agent( 2\testagent1|\testagentd)`
      // where a literal folder stem (not ending in `\` or `/`) is immediately followed by a Group(Alternation)
      // whose branches contain path separators AND at least one branch starts with whitespace or `\`!
      if (
        opts.factorPrefixes &&
        merged.length === 2 &&
        merged[0].type === 'Literal' &&
        !/[\\/\s]$/.test(merged[0].value || '') &&
        merged[1].type === 'Group' &&
        (merged[1].kind === 'capturing' || merged[1].kind === 'noncapturing') &&
        merged[1].body &&
        merged[1].body.type === 'Alternation'
      ) {
        const subBranches = merged[1].body.branches;
        const hasPathsInBranches = subBranches.some((b) =>
          branchContainsPathSeparators(splitIntoFactorTokens(b))
        );
        const hasAwkwardMidFolderContinuation = subBranches.some((b) => {
          const toks = splitIntoFactorTokens(b);
          return toks.length > 0 && isWhitespaceToken(toks[0]);
        });
        if (hasPathsInBranches && hasAwkwardMidFolderContinuation && subBranches.length <= 12) {
          changes.push(`Restored full folder names from mid-folder split "${merged[0].value}(...)"`);
          const expandedBranches = subBranches.map((b) =>
            AST.buildSequenceFromTokens([
              AST.cloneAST(merged[0]),
              ...AST.flattenSequenceElements(AST.cloneAST(b))
            ])
          );
          return Nodes.alternation(expandedBranches);
        }
      }

      if (merged.length === 0) return Nodes.sequence([]);
      if (merged.length === 1) return merged[0];
      return Nodes.sequence(merged);
    }

    if (node.type === 'Alternation') {
      // 1. Recursively simplify all branches & flatten nested unquantified Alternations `(a|(b|c))` -> `(a|b|c)`
      let branches = [];
      for (const rawBranch of node.branches) {
        const simp = simplifyNode(rawBranch, opts, changes, 'Alternation');
        if (simp.type === 'Alternation') {
          branches.push(...simp.branches);
        } else if (
          opts.flattenGroups &&
          simp.type === 'Group' &&
          (simp.kind === 'capturing' || simp.kind === 'noncapturing') &&
          simp.body &&
          simp.body.type === 'Alternation'
        ) {
          branches.push(...simp.body.branches);
        } else {
          branches.push(simp);
        }
      }

      // 2. Deduplicate identical branches
      if (opts.deduplicate) {
        const seen = new Set();
        const unique = [];
        for (const b of branches) {
          const k = tokenKey(b, opts.caseInsensitiveKeys);
          if (!seen.has(k)) {
            seen.add(k);
            unique.push(b);
          } else {
            changes.push(`Removed duplicate branch "${AST.serializeAST(b).slice(0, 45)}"`);
          }
        }
        branches = unique;
      }

      if (branches.length === 1) return branches[0];

      // 3. Factor shared readable prefix segments across branches!
      if (opts.factorPrefixes && branches.length > 1) {
        branches = factorBranchPrefixes(branches, opts, changes);
      }

      if (branches.length === 1) return branches[0];

      // 4. Factor shared readable suffix tokens across branches (e.g. `.exe`, `.ToLower()`)
      if (opts.factorSuffixes && branches.length > 1) {
        const suffixed = factorBranchSuffixes(branches, opts, changes);
        if (suffixed.type !== 'Alternation') {
          return suffixed;
        }
        branches = suffixed.branches;
      }

      if (branches.length === 1) return branches[0];
      return Nodes.alternation(branches);
    }

    return node;
  }

  function isSingleAtom(node) {
    return (
      node.type === 'CharClass' ||
      node.type === 'Escape' ||
      node.type === 'Dot' ||
      (node.type === 'Literal' && (node.value || '').length === 1)
    );
  }

  function isDotStar(node) {
    return (
      node &&
      node.type === 'Quantifier' &&
      node.symbol === '*' &&
      !node.lazy &&
      node.body &&
      node.body.type === 'Dot'
    );
  }

  function isPathSeparatorToken(tok) {
    return tok && tok.type === 'Literal' && /^[\\/]+$/.test(tok.value || '');
  }

  function isWhitespaceToken(tok) {
    if (!tok) return false;
    if (tok.type === 'Literal' && /^\s+$/.test(tok.value || '')) return true;
    if (tok.type === 'Escape' && tok.code === 's') return true;
    if (
      tok.type === 'Quantifier' &&
      tok.body &&
      tok.body.type === 'Escape' &&
      tok.body.code === 's'
    ) {
      return true;
    }
    return false;
  }

  function branchContainsPathSeparators(tokens) {
    return tokens.some((t) => isPathSeparatorToken(t));
  }

  /**
   * Trims `lcpLen` back so that in path-based branches we NEVER slice a folder
   * or filename in half at a space boundary (e.g. preventing `test agent 2\testagent1`
   * + `test agent\testagentd` from fracturing into `test agent( 2\testagent1|\testagentd)`!).
   *
   * Rule:
   * - If the branches in the group contain path separators (`\` or `/`), a shared prefix
   *   is ONLY valid if it ends cleanly on a path separator (`\` or `/`), OR right before
   *   an optional qualifier group like `(\.internal)?` / `(\s+\(x86\))?` followed by a path separator,
   *   OR consumes the entire token list of one of the branches followed immediately by a path separator
   *   or optional group in the other branches!
   * - In command-line branches (no path separators in the diverging tails, e.g.
   *   `scriptshell -NonInteractive ($env:...)` vs `scriptshell -NonInteractive [Core...]`),
   *   splitting at whitespace boundaries (` `) remains completely allowed!
   */
  function adjustLcpToCleanPathBoundary(group, rawLcpLen) {
    if (rawLcpLen <= 0) return 0;
    const firstToks = group[0].tokens;
    const isPathContext = group.some((g) => branchContainsPathSeparators(g.tokens));
    if (!isPathContext) {
      return rawLcpLen;
    }

    let len = rawLcpLen;
    while (len > 0) {
      const lastPrefixTok = firstToks[len - 1];

      // 1. Cleanest boundary: prefix ends directly on `\` or `/` (e.g. `Windows\`, `NebulaSuite\`)
      if (isPathSeparatorToken(lastPrefixTok)) {
        return len;
      }

      // 2. Prefix ends right before a Quantifier (`(\.internal)?` or `(\s+\(x86\))?`) or before `\` in all branches
      // ONLY if the remaining tokens of EVERY branch start with either an optional group or a dot/separator
      // (and NOT a space + word like `' '` + `'2'` in `'test agent 2\...'`!)
      const allRemaindersStartAtQualifierOrSep = group.every((g) => {
        if (len >= g.tokens.length) return true;
        const nextTok = g.tokens[len];
        // Never allow remainder in a path branch to start with whitespace (which means we split mid-folder name!)
        if (isWhitespaceToken(nextTok)) return false;
        // Allow remainder starting with optional group `(\.internal)?` or `.internal` domain suffix
        if (nextTok.type === 'Quantifier' && nextTok.min === 0) return true;
        if (nextTok.type === 'Literal' && /^\.[a-zA-Z0-9]+$/.test(nextTok.value || '')) return true;
        return false;
      });

      // Also verify that none of the branches continues the same folder word after a space
      // Specifically: if one branch has `\` at `g.tokens[len]` (`test agent\...`) while another has `' '` (`test agent 2\...`),
      // `allRemaindersStartAtQualifierOrSep` is FALSE because `\` is not a qualifier and `' '` is whitespace,
      // so `len` backs up until the previous `\`!
      if (allRemaindersStartAtQualifierOrSep) {
        return len;
      }

      len--;
    }
    return 0;
  }
  function isTrivialSeparatorToken(tok) {
    return tok.type === 'Literal' && /^([\\/]+|\s+)$/.test(tok.value || '');
  }

  function hasMeaningfulPrefix(tokens) {
    if (tokens.length === 0) return false;
    // At least one non-separator token (like `Device`, `Windows`, `scriptshell`, etc.)
    return tokens.some((t) => !isTrivialSeparatorToken(t));
  }

  function factorBranchPrefixes(branches, opts, changes) {
    const tokenized = branches.map((b) => ({
      branch: b,
      tokens: splitIntoFactorTokens(b)
    }));

    // Group branches by their first meaningful prefix unit:
    // If token[0] is a separator (e.g. `\` or `\\`), combine token[0] + token[1] as the bucket key
    // so `\Device\...` buckets by `\Device` rather than bare `\`!
    const buckets = new Map();
    const order = [];

    for (const item of tokenized) {
      const toks = item.tokens;
      let keyLen = 0;
      if (toks.length > 0) {
        if (isTrivialSeparatorToken(toks[0])) {
          if (toks.length >= 2) keyLen = 2;
          else keyLen = 0;
        } else {
          keyLen = 1;
        }
      }

      if (keyLen === 0) {
        const uniqueKey = '__unique__' + order.length;
        buckets.set(uniqueKey, [item]);
        order.push(uniqueKey);
      } else {
        const bucketKey = toks
          .slice(0, keyLen)
          .map((t) => tokenKey(t, opts.caseInsensitiveKeys))
          .join('\u0000');
        if (!buckets.has(bucketKey)) {
          buckets.set(bucketKey, []);
          order.push(bucketKey);
        }
        buckets.get(bucketKey).push(item);
      }
    }

    const resultBranches = [];

    for (const key of order) {
      const group = buckets.get(key);
      if (group.length === 1) {
        resultBranches.push(group[0].branch);
        continue;
      }

      // Compute Longest Common Prefix (LCP) across all items in this bucket
      const firstToks = group[0].tokens;
      let lcpLen = firstToks.length;
      for (let i = 1; i < group.length; i++) {
        const otherToks = group[i].tokens;
        lcpLen = Math.min(lcpLen, otherToks.length);
        let k = 0;
        while (
          k < lcpLen &&
          tokenKey(firstToks[k], opts.caseInsensitiveKeys) ===
            tokenKey(otherToks[k], opts.caseInsensitiveKeys)
        ) {
          k++;
        }
        lcpLen = k;
      }

      lcpLen = adjustLcpToCleanPathBoundary(group, lcpLen);

      const prefixTokens = firstToks.slice(0, lcpLen);
      if (!hasMeaningfulPrefix(prefixTokens)) {
        for (const g of group) resultBranches.push(g.branch);
        continue;
      }

      const prefixAst = AST.buildSequenceFromTokens(prefixTokens.map((t) => AST.cloneAST(t)));
      const prefixLabel = AST.serializeAST(prefixAst);
      changes.push(
        `Factored shared prefix "${prefixLabel.slice(0, 50)}" across ${group.length} branches`
      );

      // Extract remainders
      let hasEmptyRemainder = false;
      const remainderNodes = [];
      for (const g of group) {
        const remToks = g.tokens.slice(lcpLen);
        if (remToks.length === 0) {
          hasEmptyRemainder = true;
        } else {
          // If the remainder is a single Group whose body is an Alternation, unwrap its branches
          // so e.g. `Windows\deskview.exe` + `Windows\(A|B)` merges cleanly into `Windows\(deskview.exe|A|B)`!
          const remSeq = AST.buildSequenceFromTokens(remToks);
          if (
            remSeq.type === 'Group' &&
            (remSeq.kind === 'capturing' || remSeq.kind === 'noncapturing') &&
            remSeq.body &&
            remSeq.body.type === 'Alternation'
          ) {
            remainderNodes.push(...remSeq.body.branches);
          } else if (remSeq.type === 'Alternation') {
            remainderNodes.push(...remSeq.branches);
          } else {
            remainderNodes.push(remSeq);
          }
        }
      }

      let combined;
      if (remainderNodes.length === 0) {
        combined = prefixAst;
      } else {
        // Recursively simplify the remainders (so nested sub-prefixes like `Windows\` inside `\Device\HarddiskVolume[1-9]\` factor too!)
        const subAlt =
          remainderNodes.length === 1
            ? remainderNodes[0]
            : simplifyNode(Nodes.alternation(remainderNodes), opts, changes, 'Group');

        let tailNode;
        if (hasEmptyRemainder) {
          // Prefix + optional tail: `A` | `AB` -> `A(B)?`
          const wrapped =
            subAlt.type === 'Group' ? subAlt : makeGroup(subAlt, opts);
          tailNode = Nodes.quantifier(wrapped, 0, 1, '?', false);
        } else if (subAlt.type === 'Alternation') {
          tailNode = makeGroup(subAlt, opts);
        } else {
          tailNode = subAlt;
        }

        combined = AST.buildSequenceFromTokens([
          ...AST.flattenSequenceElements(prefixAst),
          tailNode
        ]);
      }

      resultBranches.push(combined);
    }

    return resultBranches;
  }

  /* ------------------------------------------------------------------------
   * Suffix Factoring (Readable Extension / Tail Token Grouping)
   * e.g. `(sessinit\.exe|polrunner\.exe|termbox\.exe)` -> `(sessinit|polrunner|termbox)\.exe`
   * Also supports partial subsets within an alternation if >= 3 items share `.exe`
   * OR when ALL branches in the alternation share a common suffix!
   * ------------------------------------------------------------------------ */
  function factorBranchSuffixes(branches, opts, changes) {
    const tokenized = branches.map((b) => ({
      branch: b,
      tokens: splitIntoFactorTokens(b)
    }));

    // Case 1: Check if ALL branches share a non-trivial suffix (and leave non-empty stems!)
    const firstToks = tokenized[0].tokens;
    let lcsLen = Math.max(0, firstToks.length - 1); // keep at least 1 token in stem
    for (let i = 1; i < tokenized.length; i++) {
      const other = tokenized[i].tokens;
      lcsLen = Math.min(lcsLen, Math.max(0, other.length - 1));
      let k = 0;
      while (
        k < lcsLen &&
        tokenKey(firstToks[firstToks.length - 1 - k], opts.caseInsensitiveKeys) ===
          tokenKey(other[other.length - 1 - k], opts.caseInsensitiveKeys)
      ) {
        k++;
      }
      lcsLen = k;
    }

    if (lcsLen > 0) {
      const suffixToks = firstToks.slice(firstToks.length - lcsLen);
      if (hasMeaningfulPrefix(suffixToks)) {
        const suffixAst = AST.buildSequenceFromTokens(suffixToks.map((t) => AST.cloneAST(t)));
        const stems = tokenized.map((item) =>
          AST.buildSequenceFromTokens(item.tokens.slice(0, item.tokens.length - lcsLen))
        );
        const simpStems = simplifyNode(Nodes.alternation(stems), opts, changes, 'Group');
        const stemNode = simpStems.type === 'Alternation' ? makeGroup(simpStems, opts) : simpStems;
        changes.push(
          `Factored shared suffix "${AST.serializeAST(suffixAst)}" across ${branches.length} branches`
        );
        return AST.buildSequenceFromTokens([
          stemNode,
          ...AST.flattenSequenceElements(suffixAst)
        ]);
      }
    }

    return Nodes.alternation(branches);
  }

  /* ------------------------------------------------------------------------
   * Subsumption / Redundancy Analyzer (Advisory hints for the user)
   * Checks if any sibling branch in an alternation is already matched by a
   * broader wildcard sibling branch (e.g. `deskview.exe` vs `(System32|...)?\.*deskview.exe`).
   * ------------------------------------------------------------------------ */
  function detectRedundantBranches(ast) {
    const hints = [];

    function inspectNode(node) {
      if (!node) return;
      if (node.type === 'Group' || node.type === 'Quantifier') {
        inspectNode(node.body);
      } else if (node.type === 'Sequence') {
        node.elements.forEach(inspectNode);
      } else if (node.type === 'Alternation') {
        checkAlternationSubsumption(node.branches);
        node.branches.forEach(inspectNode);
      }
    }

    function checkAlternationSubsumption(branches) {
      if (branches.length < 2) return;
      // Extract concrete sample string for purely literal/simple branches and test against wildcard siblings
      const compiledWildcards = [];
      const literalCandidates = [];

      branches.forEach((b, idx) => {
        const raw = AST.serializeAST(b);
        if (raw.includes('.*') || raw.includes('.+') || raw.includes('?')) {
          try {
            compiledWildcards.push({
              idx,
              node: b,
              raw,
              re: new RegExp('^(?:' + raw + ')$', 'i')
            });
          } catch (_) {
            // ignore non-JS regex constructs
          }
        }
        const sample = tryGenerateSampleLiteral(b);
        if (sample !== null) {
          literalCandidates.push({ idx, node: b, raw, sample });
        }
      });

      for (const cand of literalCandidates) {
        for (const wild of compiledWildcards) {
          if (cand.idx === wild.idx) continue;
          if (wild.re.test(cand.sample)) {
            hints.push({
              severity: 'info',
              code: 'SUBSUMED_BRANCH',
              nodeId: cand.node.id,
              title: 'Potentially redundant branch (covered by broader sibling)',
              detail: `"${cand.raw}" (e.g. "${cand.sample}") is already matched by sibling wildcard branch "${wild.raw.slice(0, 70)}${wild.raw.length > 70 ? '...' : ''}".`
            });
            break;
          }
        }
      }
    }

    function tryGenerateSampleLiteral(node) {
      if (!node) return '';
      if (node.type === 'Literal') return node.value;
      if (node.type === 'CharClass') {
        const m = node.inner.match(/[a-zA-Z0-9]/);
        return m && !node.negated ? m[0] : null;
      }
      if (node.type === 'Escape') {
        if (node.code === 's') return ' ';
        if (node.code === 'd') return '1';
        return null;
      }
      if (node.type === 'Quantifier') {
        if (node.min === 0) return tryGenerateSampleLiteral(node.body) || '';
        const s = tryGenerateSampleLiteral(node.body);
        return s !== null ? s.repeat(node.min) : null;
      }
      if (node.type === 'Sequence') {
        let out = '';
        for (const el of node.elements) {
          const s = tryGenerateSampleLiteral(el);
          if (s === null) return null;
          out += s;
        }
        return out;
      }
      if (node.type === 'Group' && (node.kind === 'capturing' || node.kind === 'noncapturing')) {
        return tryGenerateSampleLiteral(node.body);
      }
      return null;
    }

    inspectNode(ast);
    return hints;
  }

  RegexApp.Simplifier = {
    splitIntoFactorTokens,
    simplifyAST,
    detectRedundantBranches
  };
})();
