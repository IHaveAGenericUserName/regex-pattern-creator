/* ==========================================================================
 * RegexApp - Live Branch-Attributed Test Bench
 * Tests multi-line paths/commands against the pattern and instruments every
 * AST branch with temporary capture groups to illuminate the exact matched
 * route in the Flow Graph and Outline Tree!
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;

  /**
   * Builds an instrumented JS regex from `rootAst` where every Alternation branch
   * and Group is wrapped in a tracked capture group `(...)` mapped to its AST node IDs!
   */
  function buildInstrumentedMatcher(rootAst, options) {
    const opts = Object.assign(
      {
        caseInsensitive: true,
        fullLineMatch: false
      },
      options || {}
    );

    const groupIndexToNodeIds = [null]; // 1-based capture group index -> array of AST node IDs
    let hasInlineIgnoreCase = false;

    function collectNodeSubtreeIds(node, acc) {
      if (!node) return acc;
      acc.push(node.id);
      // Do not automatically mark ALL branches of an inner alternation; inner branches get their own capture groups!
      if (node.type === 'Sequence') {
        for (const el of node.elements) {
          if (el.type !== 'Alternation' && !(el.type === 'Group' && el.body && el.body.type === 'Alternation')) {
            collectNodeSubtreeIds(el, acc);
          } else {
            acc.push(el.id);
          }
        }
      } else if (node.type === 'Group') {
        if (node.body && node.body.type !== 'Alternation') {
          collectNodeSubtreeIds(node.body, acc);
        } else if (node.body) {
          acc.push(node.body.id);
        }
      } else if (node.type === 'Quantifier') {
        if (node.body && node.body.type !== 'Alternation' && !(node.body.type === 'Group' && node.body.body && node.body.body.type === 'Alternation')) {
          collectNodeSubtreeIds(node.body, acc);
        } else if (node.body) {
          acc.push(node.body.id);
        }
      }
      return acc;
    }

    function emit(node) {
      if (!node) return '';

      switch (node.type) {
        case 'Literal':
          return node.raw !== undefined ? node.raw : AST.escapeLiteralString(node.value || '');
        case 'Dot':
          return '.';
        case 'Anchor':
          if (node.raw === '\\A') return '^';
          if (node.raw === '\\z' || node.raw === '\\Z') return '$';
          return node.raw;
        case 'Escape':
        case 'CharClass':
          return node.raw;
        case 'Quantifier': {
          let bodyStr = emit(node.body);
          const needsWrap =
            node.body.type === 'Alternation' ||
            node.body.type === 'Sequence' ||
            (node.body.type === 'Literal' && (node.body.value || '').length > 1);
          if (needsWrap) {
            bodyStr = '(?:' + bodyStr + ')';
          }
          // Strip possessive `+` for JS RegExp evaluation if present
          const cleanSym =
            node.symbol.length > 1 && node.symbol.endsWith('+')
              ? node.symbol.slice(0, -1)
              : node.symbol;
          return bodyStr + cleanSym + (node.lazy ? '?' : '');
        }
        case 'Group': {
          if (node.kind === 'inlineFlag') {
            if (node.flags && node.flags.includes('i')) hasInlineIgnoreCase = true;
            return '';
          }
          if (node.kind === 'flags') {
            if (node.flags && node.flags.includes('i')) hasInlineIgnoreCase = true;
            return '(?:' + emit(node.body) + ')';
          }
          if (node.kind === 'lookahead') return '(?=' + AST.serializeAST(node.body) + ')';
          if (node.kind === 'negLookahead') return '(?!' + AST.serializeAST(node.body) + ')';
          if (node.kind === 'lookbehind') return '(?<=' + AST.serializeAST(node.body) + ')';
          if (node.kind === 'negLookbehind') return '(?<!' + AST.serializeAST(node.body) + ')';

          // Track group match
          const ids = collectNodeSubtreeIds(node, []);
          groupIndexToNodeIds.push(ids);
          return '(' + emit(node.body) + ')';
        }
        case 'Sequence':
          return (node.elements || [])
            .map((el) => {
              const s = emit(el);
              return el.type === 'Alternation' ? '(?:' + s + ')' : s;
            })
            .join('');
        case 'Alternation': {
          return (node.branches || [])
            .map((branch) => {
              const ids = collectNodeSubtreeIds(branch, [node.id]);
              groupIndexToNodeIds.push(ids);
              return '(' + emit(branch) + ')';
            })
            .join('|');
        }
        default:
          return '';
      }
    }

    // Also collect root-level non-alternation node IDs that always participate when match succeeds
    const rootAlwaysIds = collectNodeSubtreeIds(rootAst, []);

    const instrumentedBody = emit(rootAst);
    const patternSource = opts.fullLineMatch
      ? '^(?:' + instrumentedBody + ')$'
      : instrumentedBody;

    const flags = opts.caseInsensitive || hasInlineIgnoreCase ? 'i' : '';

    let regex = null;
    let compileError = null;
    try {
      regex = new RegExp(patternSource, flags);
    } catch (err) {
      compileError = err.message;
    }

    return {
      regex,
      compileError,
      groupIndexToNodeIds,
      rootAlwaysIds
    };
  }

  /**
   * Runs a list of test lines against the AST and returns match details + traced node IDs.
   */
  function evaluateTestLines(rootAst, linesText, options) {
    const rawLines = String(linesText || '').split(/\r?\n/);
    const lines = rawLines.filter((l) => l.trim().length > 0);

    const matcher = buildInstrumentedMatcher(rootAst, options);
    if (matcher.compileError || !matcher.regex) {
      return {
        compileError: matcher.compileError || 'Invalid regular expression',
        results: []
      };
    }

    const results = lines.map((line, idx) => {
      const m = matcher.regex.exec(line);
      if (!m) {
        return {
          index: idx,
          line,
          matched: false,
          matchStart: -1,
          matchEnd: -1,
          matchedText: '',
          tracedNodeIds: []
        };
      }

      const tracedSet = new Set(matcher.rootAlwaysIds);
      for (let g = 1; g < m.length; g++) {
        if (m[g] !== undefined) {
          const ids = matcher.groupIndexToNodeIds[g] || [];
          for (const id of ids) tracedSet.add(id);
        }
      }

      return {
        index: idx,
        line,
        matched: true,
        matchStart: m.index,
        matchEnd: m.index + m[0].length,
        matchedText: m[0],
        tracedNodeIds: Array.from(tracedSet)
      };
    });

    return {
      compileError: null,
      results
    };
  }

  RegexApp.Tester = {
    buildInstrumentedMatcher,
    evaluateTestLines
  };
})();
