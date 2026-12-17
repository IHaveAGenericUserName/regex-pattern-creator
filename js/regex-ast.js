/* ==========================================================================
 * RegexApp - AST Parser, Path-Segment Splitter, Serializer & RE2 Validator
 * Self-contained classic script (works directly over file:// without server)
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});

  let _nextId = 1;
  function nextId() {
    return 'n' + (_nextId++);
  }

  function resetIds() {
    _nextId = 1;
  }

  // Deep clone AST assigning fresh node IDs (or preserving if keepIds=true)
  function cloneAST(node, keepIds) {
    if (!node) return null;
    const copy = {};
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (k === 'id') {
        copy.id = keepIds ? v : nextId();
      } else if (Array.isArray(v)) {
        copy[k] = v.map((item) =>
          item && typeof item === 'object' && item.type ? cloneAST(item, keepIds) : item
        );
      } else if (v && typeof v === 'object' && v.type) {
        copy[k] = cloneAST(v, keepIds);
      } else if (v && typeof v === 'object') {
        copy[k] = JSON.parse(JSON.stringify(v));
      } else {
        copy[k] = v;
      }
    }
    return copy;
  }

  // Meta characters that require escaping outside character classes
  const REGEX_META = new Set(['\\', '^', '$', '.', '|', '?', '*', '+', '(', ')', '[', ']', '{', '}']);

  function escapeLiteralChar(ch) {
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    if (REGEX_META.has(ch)) return '\\' + ch;
    return ch;
  }

  function escapeLiteralString(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      out += escapeLiteralChar(str[i]);
    }
    return out;
  }

  // Node factory helpers
  const Nodes = {
    literal(value, raw) {
      return {
        id: nextId(),
        type: 'Literal',
        value: value,
        raw: raw !== undefined ? raw : escapeLiteralString(value)
      };
    },
    dot() {
      return { id: nextId(), type: 'Dot' };
    },
    anchor(kind, raw) {
      return { id: nextId(), type: 'Anchor', kind: kind, raw: raw };
    },
    escape(code, raw) {
      return { id: nextId(), type: 'Escape', code: code, raw: raw };
    },
    charClass(raw, negated, inner) {
      return {
        id: nextId(),
        type: 'CharClass',
        raw: raw,
        negated: !!negated,
        inner: inner || ''
      };
    },
    quantifier(body, min, max, symbol, lazy) {
      return {
        id: nextId(),
        type: 'Quantifier',
        body: body,
        min: min,
        max: max, // Infinity for unbounded
        symbol: symbol,
        lazy: !!lazy
      };
    },
    group(body, kind, flags, name) {
      // kind: 'capturing' | 'noncapturing' | 'flags' | 'inlineFlag' | 'lookahead' | 'negLookahead' | 'lookbehind' | 'negLookbehind' | 'named'
      return {
        id: nextId(),
        type: 'Group',
        kind: kind || 'capturing',
        flags: flags || '',
        name: name || '',
        body: body
      };
    },
    sequence(elements) {
      return {
        id: nextId(),
        type: 'Sequence',
        elements: elements || []
      };
    },
    alternation(branches) {
      return {
        id: nextId(),
        type: 'Alternation',
        branches: branches || []
      };
    }
  };

  /* ------------------------------------------------------------------------
   * Recursive-Descent Regex Parser
   * Coalesces consecutive literal characters into clean Literal tokens, while
   * separating quantified single literals properly (e.g. `ab?` -> Literal('a') + Quantifier(Literal('b'), '?')).
   * ------------------------------------------------------------------------ */
  function parseRegex(pattern) {
    const src = String(pattern || '');
    let pos = 0;
    const warnings = [];

    function peek() {
      return pos < src.length ? src[pos] : '';
    }

    function parseAlternation(stopAtParen) {
      const branches = [parseSequence(stopAtParen)];
      while (pos < src.length && src[pos] === '|') {
        pos++; // consume '|'
        branches.push(parseSequence(stopAtParen));
      }
      if (branches.length === 1) {
        return branches[0];
      }
      return Nodes.alternation(branches);
    }

    function parseSequence(stopAtParen) {
      const elements = [];

      while (pos < src.length) {
        const ch = src[pos];
        if (ch === '|') break;
        if (ch === ')') {
          if (stopAtParen) break;
          // Unmatched ')' at top-level -> treat as literal with warning
          warnings.push({
            pos: pos,
            level: 'error',
            message: `Unmatched closing parenthesis ')' at index ${pos}.`
          });
          pos++;
          appendCharToSequence(elements, ')', '\\)');
          continue;
        }

        const atom = parseAtom();
        if (!atom) continue;

        // Check if followed by quantifier
        const quant = tryParseQuantifier();
        if (quant) {
          // If atom was a single char literal or another node, wrap it
          elements.push(
            Nodes.quantifier(atom, quant.min, quant.max, quant.symbol, quant.lazy)
          );
        } else {
          // Coalesce consecutive Literal nodes!
          const prev = elements.length > 0 ? elements[elements.length - 1] : null;
          if (prev && prev.type === 'Literal' && atom.type === 'Literal') {
            prev.value += atom.value;
            prev.raw += atom.raw;
          } else {
            elements.push(atom);
          }
        }
      }

      if (elements.length === 0) {
        return Nodes.sequence([]);
      }
      if (elements.length === 1) {
        return elements[0];
      }
      return Nodes.sequence(elements);
    }

    function appendCharToSequence(elements, val, raw) {
      const prev = elements.length > 0 ? elements[elements.length - 1] : null;
      if (prev && prev.type === 'Literal') {
        prev.value += val;
        prev.raw += raw;
      } else {
        elements.push(Nodes.literal(val, raw));
      }
    }

    function parseAtom() {
      const start = pos;
      const ch = src[pos];

      if (ch === '^') {
        pos++;
        return Nodes.anchor('start', '^');
      }
      if (ch === '$') {
        pos++;
        return Nodes.anchor('end', '$');
      }
      if (ch === '.') {
        pos++;
        return Nodes.dot();
      }
      if (ch === '[') {
        return parseCharClass();
      }
      if (ch === '(') {
        return parseGroup();
      }
      if (ch === '\\') {
        return parseEscape();
      }
      if (ch === '*' || ch === '+' || ch === '?') {
        warnings.push({
          pos: start,
          level: 'error',
          message: `Dangling quantifier '${ch}' at index ${start} without preceding token.`
        });
        pos++;
        return Nodes.literal(ch, '\\' + ch);
      }

      pos++;
      return Nodes.literal(ch, ch === '{' || ch === '}' || ch === ']' ? ch : escapeLiteralChar(ch));
    }

    function parseEscape() {
      const start = pos;
      pos++; // skip '\'
      if (pos >= src.length) {
        warnings.push({
          pos: start,
          level: 'error',
          message: 'Trailing backslash at end of pattern.'
        });
        return Nodes.literal('\\', '\\\\');
      }

      const ch = src[pos++];
      // Shorthand character classes & anchors
      if ('dDsSwW'.includes(ch)) {
        return Nodes.escape(ch, '\\' + ch);
      }
      if (ch === 'b' || ch === 'B' || ch === 'A' || ch === 'z' || ch === 'Z') {
        return Nodes.anchor(ch, '\\' + ch);
      }
      // Backreferences \1 .. \9 (unsupported in RE2!)
      if (ch >= '1' && ch <= '9') {
        let digits = ch;
        while (pos < src.length && src[pos] >= '0' && src[pos] <= '9') {
          digits += src[pos++];
        }
        return Nodes.escape('backref:' + digits, '\\' + digits);
      }
      // Hex / Unicode escapes \xHH, \uHHHH, \p{...}, \P{...}
      if (ch === 'x') {
        if (src[pos] === '{') {
          const close = src.indexOf('}', pos);
          if (close !== -1) {
            const raw = src.slice(start, close + 1);
            pos = close + 1;
            return Nodes.escape('hex', raw);
          }
        } else if (pos + 2 <= src.length && /^[0-9a-fA-F]{2}$/.test(src.slice(pos, pos + 2))) {
          const raw = src.slice(start, pos + 2);
          pos += 2;
          return Nodes.escape('hex', raw);
        }
      }
      if ((ch === 'p' || ch === 'P') && src[pos] === '{') {
        const close = src.indexOf('}', pos);
        if (close !== -1) {
          const raw = src.slice(start, close + 1);
          pos = close + 1;
          return Nodes.escape('unicodeProp', raw);
        }
      }
      // Control whitespace escapes
      if (ch === 'n') return Nodes.literal('\n', '\\n');
      if (ch === 'r') return Nodes.literal('\r', '\\r');
      if (ch === 't') return Nodes.literal('\t', '\\t');
      if (ch === '0') return Nodes.escape('null', '\\0');

      // Escaped literal punctuation (e.g. \\, \., \$, \(, \), \[, \], etc.)
      return Nodes.literal(ch, '\\' + ch);
    }

    function parseCharClass() {
      const start = pos;
      pos++; // skip '['
      let negated = false;
      if (src[pos] === '^') {
        negated = true;
        pos++;
      }
      const innerStart = pos;
      // In regex character classes, a leading ']' right after '[' or '[^' is literal
      if (src[pos] === ']') {
        pos++;
      }
      let closed = false;
      while (pos < src.length) {
        if (src[pos] === '\\') {
          pos += 2;
          continue;
        }
        if (src[pos] === ']') {
          closed = true;
          break;
        }
        pos++;
      }
      if (!closed) {
        warnings.push({
          pos: start,
          level: 'error',
          message: `Unclosed character class '[' starting at index ${start}.`
        });
        const inner = src.slice(innerStart);
        return Nodes.charClass('[' + (negated ? '^' : '') + inner + ']', negated, inner);
      }
      const inner = src.slice(innerStart, pos);
      pos++; // skip ']'
      const raw = src.slice(start, pos);
      return Nodes.charClass(raw, negated, inner);
    }

    function parseGroup() {
      const start = pos;
      pos++; // skip '('
      let kind = 'capturing';
      let flags = '';
      let name = '';

      if (src[pos] === '?') {
        pos++; // skip '?'
        if (src[pos] === ':') {
          pos++;
          kind = 'noncapturing';
        } else if (src[pos] === '=') {
          pos++;
          kind = 'lookahead';
        } else if (src[pos] === '!') {
          pos++;
          kind = 'negLookahead';
        } else if (src[pos] === '<') {
          pos++;
          if (src[pos] === '=') {
            pos++;
            kind = 'lookbehind';
          } else if (src[pos] === '!') {
            pos++;
            kind = 'negLookbehind';
          } else {
            // Named group (?<name>...)
            const gt = src.indexOf('>', pos);
            if (gt !== -1) {
              name = src.slice(pos, gt);
              pos = gt + 1;
              kind = 'named';
            }
          }
        } else if (src[pos] === 'P' && src[pos + 1] === '<') {
          // RE2 / Python named group (?P<name>...)
          pos += 2;
          const gt = src.indexOf('>', pos);
          if (gt !== -1) {
            name = src.slice(pos, gt);
            pos = gt + 1;
            kind = 'namedP';
          }
        } else {
          // Inline flags: (?i) or (?i:...) or (?im-s:...)
          const flagMatch = src.slice(pos).match(/^([imsU-]+)([:)])/);
          if (flagMatch) {
            flags = flagMatch[1];
            pos += flagMatch[1].length;
            if (src[pos] === ')') {
              pos++; // standalone inline flag like (?i)
              return Nodes.group(null, 'inlineFlag', flags, '');
            }
            if (src[pos] === ':') {
              pos++;
              kind = 'flags';
            }
          } else {
            warnings.push({
              pos: start,
              level: 'warning',
              message: `Unrecognized group modifier at index ${start}.`
            });
          }
        }
      }

      const body = parseAlternation(true);
      if (src[pos] === ')') {
        pos++;
      } else {
        warnings.push({
          pos: start,
          level: 'error',
          message: `Unclosed group '(' starting at index ${start}.`
        });
      }
      return Nodes.group(body, kind, flags, name);
    }

    function tryParseQuantifier() {
      if (pos >= src.length) return null;
      const ch = src[pos];
      let min = 0;
      let max = 0;
      let symbol = '';

      if (ch === '?') {
        pos++;
        min = 0;
        max = 1;
        symbol = '?';
      } else if (ch === '*') {
        pos++;
        min = 0;
        max = Infinity;
        symbol = '*';
      } else if (ch === '+') {
        pos++;
        min = 1;
        max = Infinity;
        symbol = '+';
      } else if (ch === '{') {
        const m = src.slice(pos).match(/^\{(\d+)(?:,(\d*))?\}/);
        if (!m) return null;
        pos += m[0].length;
        symbol = m[0];
        min = parseInt(m[1], 10);
        if (m[2] === undefined) {
          max = min;
        } else if (m[2] === '') {
          max = Infinity;
        } else {
          max = parseInt(m[2], 10);
        }
      } else {
        return null;
      }

      let lazy = false;
      if (src[pos] === '?') {
        lazy = true;
        pos++;
      } else if (src[pos] === '+') {
        // Possessive quantifier (e.g. .*+, a++) - unsupported in RE2
        warnings.push({
          pos: pos,
          level: 'warning',
          message: `Possessive quantifier '${symbol}+' at index ${pos} is not supported in RE2.`
        });
        symbol += '+';
        pos++;
      }

      return { min, max, symbol, lazy };
    }

    const ast = parseAlternation(false);
    return { ast, warnings };
  }

  /* ------------------------------------------------------------------------
   * AST Serializer (Compact & Indented Multi-line Pretty Printer)
   * options: { preferNonCapturing: false, forceGroupKind: null, pretty: false }
   * ------------------------------------------------------------------------ */
  function serializeAST(node, options, parentType) {
    if (!node) return '';
    const opts = options || {};

    switch (node.type) {
      case 'Literal':
        return node.raw !== undefined ? node.raw : escapeLiteralString(node.value || '');
      case 'Dot':
        return '.';
      case 'Anchor':
      case 'Escape':
      case 'CharClass':
        return node.raw;
      case 'Quantifier': {
        let bodyStr = serializeAST(node.body, opts, 'Quantifier');
        // If body is Sequence, Alternation, or multi-char Literal, wrap in group!
        const needsWrap =
          node.body.type === 'Alternation' ||
          node.body.type === 'Sequence' ||
          (node.body.type === 'Literal' && (node.body.value || '').length > 1);
        if (needsWrap) {
          const prefix = opts.preferNonCapturing ? '(?:' : '(';
          bodyStr = prefix + bodyStr + ')';
        }
        return bodyStr + node.symbol + (node.lazy ? '?' : '');
      }
      case 'Group': {
        if (node.kind === 'inlineFlag') {
          return '(?' + node.flags + ')';
        }
        let open = '(';
        if (node.kind === 'noncapturing') {
          open = opts.forceCapturingGroups ? '(' : '(?:';
        } else if (node.kind === 'capturing') {
          open = opts.forceNonCapturingGroups ? '(?:' : '(';
        } else if (node.kind === 'flags') {
          open = '(?' + node.flags + ':';
        } else if (node.kind === 'named') {
          open = '(?<' + node.name + '>';
        } else if (node.kind === 'namedP') {
          open = '(?P<' + node.name + '>';
        } else if (node.kind === 'lookahead') {
          open = '(?=';
        } else if (node.kind === 'negLookahead') {
          open = '(?!';
        } else if (node.kind === 'lookbehind') {
          open = '(?<=';
        } else if (node.kind === 'negLookbehind') {
          open = '(?<!';
        }
        return open + serializeAST(node.body, opts, 'Group') + ')';
      }
      case 'Sequence': {
        return (node.elements || [])
          .map((el) => {
            const s = serializeAST(el, opts, 'Sequence');
            // Bare Alternation inside Sequence must be wrapped in parentheses to preserve precedence
            if (el.type === 'Alternation') {
              const prefix = opts.preferNonCapturing ? '(?:' : '(';
              return prefix + s + ')';
            }
            return s;
          })
          .join('');
      }
      case 'Alternation': {
        return (node.branches || [])
          .map((b) => serializeAST(b, opts, 'Alternation'))
          .join('|');
      }
      default:
        return '';
    }
  }

  // Indented multi-line readable view for complex nested alternations
  function prettyPrintAST(node, options, indentLevel) {
    if (!node) return '';
    const opts = options || {};
    const depth = indentLevel || 0;
    const pad = '  '.repeat(depth);
    const childPad = '  '.repeat(depth + 1);

    if (node.type === 'Alternation') {
      const compact = serializeAST(node, opts);
      if (compact.length <= 52 && depth > 0) {
        return compact;
      }
      return node.branches
        .map((b, idx) => {
          const prefix = idx === 0 ? (depth === 0 ? '' : childPad) : (depth === 0 ? '| ' : childPad + '| ');
          return prefix + prettyPrintAST(b, opts, depth + 1).trimStart();
        })
        .join('\n');
    }

    if (node.type === 'Group') {
      if (node.kind === 'inlineFlag') return '(?' + node.flags + ')';
      const compact = serializeAST(node, opts);
      if (compact.length <= 60 || !node.body || node.body.type !== 'Alternation') {
        return compact;
      }
      let open = '(';
      if (node.kind === 'noncapturing') open = opts.forceCapturingGroups ? '(' : '(?:';
      else if (node.kind === 'capturing') open = opts.forceNonCapturingGroups ? '(?:' : '(';
      else if (node.kind === 'flags') open = '(?' + node.flags + ':';
      else if (node.kind === 'named') open = '(?<' + node.name + '>';
      else if (node.kind === 'namedP') open = '(?P<' + node.name + '>';

      const inner = node.body.branches
        .map((b, idx) => {
          const bar = idx === 0 ? '  ' : '| ';
          return childPad + bar + prettyPrintAST(b, opts, depth + 1).trimStart();
        })
        .join('\n');
      return open + '\n' + inner + '\n' + pad + ')';
    }

    if (node.type === 'Sequence') {
      return node.elements
        .map((el) => {
          if (el.type === 'Alternation') {
            const g = Nodes.group(el, opts.preferNonCapturing ? 'noncapturing' : 'capturing');
            return prettyPrintAST(g, opts, depth);
          }
          return prettyPrintAST(el, opts, depth);
        })
        .join('');
    }

    if (node.type === 'Quantifier') {
      const inner = prettyPrintAST(node.body, opts, depth);
      const needsWrap =
        node.body.type === 'Alternation' ||
        node.body.type === 'Sequence' ||
        (node.body.type === 'Literal' && (node.body.value || '').length > 1);
      const prefix = opts.preferNonCapturing ? '(?:' : '(';
      const wrapped = needsWrap ? prefix + inner + ')' : inner;
      return wrapped + node.symbol + (node.lazy ? '?' : '');
    }

    return serializeAST(node, opts);
  }

  /* ------------------------------------------------------------------------
   * Path-Segment & Token Splitter for Readable Display & Segment Factoring
   * Splits a Sequence's atoms at path boundaries (`\`, `/`) and whitespace
   * boundaries so operations and views work on clean path/command tokens.
   * ------------------------------------------------------------------------ */
  function flattenSequenceElements(node) {
    if (!node) return [];
    if (node.type === 'Sequence') {
      const out = [];
      for (const el of node.elements) {
        if (el.type === 'Sequence') {
          out.push(...flattenSequenceElements(el));
        } else {
          out.push(el);
        }
      }
      return out;
    }
    return [node];
  }

  // Splits a Literal string into sub-literals after path separators `\` or `/` or spaces
  // e.g. `\Device\HarddiskVolume` -> [`\`, `Device\`, `HarddiskVolume`]
  // Keeps separator attached to the preceding segment (except leading `\` or `\\`) so paths read cleanly!
  function splitLiteralIntoTokens(litNode) {
    const val = litNode.value || '';
    if (val.length <= 1) return [cloneAST(litNode)];

    const tokens = [];
    let i = 0;

    // Preserve leading UNC `\\` or root `\` together with first folder or as root prefix
    while (i < val.length) {
      let start = i;
      if (i === 0 && val[0] === '\\' && val[1] === '\\') {
        i = 2;
        tokens.push(Nodes.literal('\\\\', '\\\\\\\\'));
        continue;
      }
      if (i === 0 && (val[0] === '\\' || val[0] === '/')) {
        i = 1;
        tokens.push(Nodes.literal(val[0], escapeLiteralString(val[0])));
        continue;
      }

      while (i < val.length) {
        const ch = val[i];
        i++;
        if (ch === '\\' || ch === '/' || ch === ' ') {
          break;
        }
      }
      const slice = val.slice(start, i);
      tokens.push(Nodes.literal(slice, escapeLiteralString(slice)));
    }
    return tokens;
  }

  // Converts any AST node into an array of fine-grained token AST nodes (splitting multi-segment literals)
  function tokenizeSequence(node) {
    const flat = flattenSequenceElements(node);
    const tokens = [];
    for (const el of flat) {
      if (el.type === 'Literal') {
        tokens.push(...splitLiteralIntoTokens(el));
      } else {
        tokens.push(cloneAST(el));
      }
    }
    return tokens;
  }

  // Re-coalesce adjacent Literal nodes in a Sequence so AST stays compact and clean
  function coalesceLiteralsInSequence(elements) {
    const out = [];
    for (const el of elements) {
      if (!el) continue;
      if (el.type === 'Sequence') {
        const inner = coalesceLiteralsInSequence(el.elements);
        for (const sub of inner) {
          appendOrMergeLiteral(out, sub);
        }
      } else {
        appendOrMergeLiteral(out, el);
      }
    }
    return out;
  }

  function appendOrMergeLiteral(arr, item) {
    const prev = arr.length > 0 ? arr[arr.length - 1] : null;
    if (prev && prev.type === 'Literal' && item.type === 'Literal') {
      prev.value += item.value;
      prev.raw = (prev.raw !== undefined ? prev.raw : escapeLiteralString(prev.value)) +
                 (item.raw !== undefined ? item.raw : escapeLiteralString(item.value));
      // Keep raw canonical
      prev.raw = escapeLiteralString(prev.value);
    } else {
      arr.push(item);
    }
  }

  function buildSequenceFromTokens(tokens) {
    const merged = coalesceLiteralsInSequence(tokens);
    if (merged.length === 0) return Nodes.sequence([]);
    if (merged.length === 1) return merged[0];
    return Nodes.sequence(merged);
  }

  /* ------------------------------------------------------------------------
   * Visual Grouping for Flow Graph & Outline Tree
   * Groups consecutive path tokens into readable visual cards:
   * - Keeps root paths like `\Device\HarddiskVolume[1-9]\` together as one card
   * - Splits intermediate folder segments from the trailing filename/binary stem
   *   (e.g. `test agent 2\testagent1` -> `test agent 2\` [folder] + `testagent1` [binary])
   *   so folders and binaries are always visually distinct cards!
   * ------------------------------------------------------------------------ */
  const EXECUTABLE_EXT_RE = /^\.(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|scr|com|cpl)$/i;

  function isExecutableExtensionCard(card) {
    if (!card) return false;
    const text = formatNodeDisplayText(card).trim();
    return EXECUTABLE_EXT_RE.test(text);
  }

  // Returns true when a card starts with a path separator `\` or `/` or share suffix `$\`
  // (e.g. `\`, `\.*`, `$\`), indicating the preceding group/alternation represents folder/share names!
  function isFolderFollowingCard(card) {
    if (!card) return false;
    const text = formatNodeDisplayText(card);
    return /^[\\/]/.test(text) || /^\$[\\/]/.test(text);
  }

  function startsWithExecutableExtension(elements, startIdx) {
    if (startIdx >= elements.length) return false;
    const el = elements[startIdx];
    if (el.type === 'Literal') {
      return /^\.(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|scr|com|cpl)\b/i.test(el.value || '');
    }
    return false;
  }

  function splitLiteralFolderAndLeaf(litNode, hasMoreElementsAfter, followedByExt) {
    const val = litNode.value || '';
    if (!val) return [litNode];

    // Only split `folder\leaf` (or `\leaf`) when there is a non-empty leaf after the last `\`
    // AND either this is the end of the sequence (`!hasMoreElementsAfter`) OR the next element is an extension!
    if (hasMoreElementsAfter && !followedByExt) {
      return [litNode];
    }

    const lastSlash = Math.max(val.lastIndexOf('\\'), val.lastIndexOf('/'));
    if (lastSlash < 0 || lastSlash === val.length - 1) {
      return [litNode];
    }

    const folderPart = val.slice(0, lastSlash + 1);
    const leafPart = val.slice(lastSlash + 1);

    // Keep UNC server roots (`\\server`) intact if `folderPart === '\\\\'`,
    // otherwise split single `\` from `\leaf` (e.g. `\testagentd` -> `\` + `testagentd`!)
    if (folderPart === '\\\\') {
      return [litNode];
    }

    return [
      {
        id: litNode.id,
        sourceIds: [litNode.id],
        type: 'Literal',
        value: folderPart,
        raw: escapeLiteralString(folderPart)
      },
      {
        id: litNode.id,
        sourceIds: [litNode.id],
        type: 'Literal',
        value: leafPart,
        raw: escapeLiteralString(leafPart),
        isSplitLeaf: true
      }
    ];
  }

  function groupSequenceForDisplay(seqNode) {
    const rawElements = flattenSequenceElements(seqNode);

    // Pre-pass: split trailing `folder\binary` literals so folder (`purple`) and binary (`green`) get separate visual cards!
    const elements = [];
    for (let i = 0; i < rawElements.length; i++) {
      const el = rawElements[i];
      if (el.type === 'Literal') {
        const hasMore = i < rawElements.length - 1;
        const followedByExt = startsWithExecutableExtension(rawElements, i + 1);
        const prev = i > 0 ? rawElements[i - 1] : null;
        const precededByWildcard =
          prev && prev.type === 'Quantifier' && prev.body && prev.body.type === 'Dot';
        const tagged = precededByWildcard
          ? Object.assign({}, el, { _precededByWildcard: true })
          : el;
        const parts = splitLiteralFolderAndLeaf(tagged, hasMore, followedByExt);
        if (parts.length === 2) {
          elements.push(parts[0]);
          // Mark boundary so flushBuffer separates folder card from binary leaf card!
          elements.push({ type: '__CARD_BREAK__' });
          elements.push(parts[1]);
          continue;
        }
      }
      elements.push(el);
    }

    const cards = [];
    let buffer = [];

    function flushBuffer() {
      if (buffer.length === 0) return;
      if (buffer.length === 1) {
        cards.push(buffer[0]);
      } else {
        cards.push({
          id: buffer[0].id,
          sourceIds: Array.from(new Set(buffer.map((b) => b.id))),
          type: 'DisplaySegment',
          elements: buffer.slice()
        });
      }
      buffer = [];
    }

    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      if (el.type === '__CARD_BREAK__') {
        flushBuffer();
        continue;
      }

      // Wildcards `.*` or `.+` get their own clean wildcard badge!
      const isDotWildcard =
        el.type === 'Quantifier' &&
        el.body &&
        el.body.type === 'Dot';

      // Groups or Alternations or Optional Groups get their own branching structure
      const isBranching =
        el.type === 'Alternation' ||
        el.type === 'Group' ||
        (el.type === 'Quantifier' &&
          el.body &&
          (el.body.type === 'Group' || el.body.type === 'Alternation'));

      const isAnchor = el.type === 'Anchor';

      if (isBranching || isDotWildcard || isAnchor) {
        flushBuffer();
        cards.push(el);
      } else {
        // Also break card right after a path separator `\` if the buffer already holds a folder segment
        // AND the remaining elements up to the end (or next branching node) form a clean leaf binary!
        buffer.push(el);
        if (
          el.type === 'Literal' &&
          /[\\/]$/.test(el.value || '') &&
          !isRootDeviceIncompletePrefix(buffer, elements, i)
        ) {
          // Peek ahead: if next element is a pure leaf literal (no slashes) at the end of sequence, split card here!
          const nextEl = elements[i + 1];
          const afterNext = elements[i + 2];
          if (
            nextEl &&
            nextEl.type === 'Literal' &&
            !/[\\/]/.test(nextEl.value || '') &&
            (!afterNext || startsWithExecutableExtension(elements, i + 2))
          ) {
            flushBuffer();
          }
        }
      }
    }
    flushBuffer();
    return cards;
  }

  function isRootDeviceIncompletePrefix(buffer, elements, idx) {
    // Keep `\Device\HarddiskVolume[1-9]\` together rather than breaking after `\Device\`
    const combined = buffer
      .map((b) => (b.type === 'Literal' ? b.value : serializeAST(b)))
      .join('');
    return /^\\Device\\$/i.test(combined);
  }

  // Human-friendly label for display nodes (unescapes `\\` -> `\`, `\.` -> `.`, keeping regex classes readable)
  function formatNodeDisplayText(node) {
    if (!node) return '(empty)';
    if (node.type === 'Literal') {
      return node.value.replace(/\n/g, '\\n').replace(/\t/g, '\\t') || '(empty)';
    }
    if (node.type === 'Dot') return 'ANY CHAR (.)';
    if (node.type === 'Anchor') {
      if (node.raw === '^') return '^ START';
      if (node.raw === '$') return 'END $';
      return node.raw;
    }
    if (node.type === 'Escape') {
      if (node.raw === '\\s') return 'SPACE (\\s)';
      if (node.raw === '\\d') return 'DIGIT (\\d)';
      return node.raw;
    }
    if (node.type === 'CharClass') return node.raw;
    if (node.type === 'Quantifier') {
      if (node.body && node.body.type === 'Dot') {
        if (node.symbol === '*' && !node.lazy) return '.* (any chars)';
        if (node.symbol === '*' && node.lazy) return '.*? (any lazy)';
        if (node.symbol === '+') return '.+ (1+ chars)';
      }
      if (node.body && node.body.type === 'Escape' && node.body.raw === '\\s' && node.symbol === '+') {
        return '\\s+';
      }
      return serializeAST(node);
    }
    if (node.type === 'DisplaySegment') {
      return node.elements
        .map((e) => {
          if (e.type === 'Literal') return e.value;
          return serializeAST(e);
        })
        .join('');
    }
    return serializeAST(node);
  }

  /* ------------------------------------------------------------------------
   * RE2 Compatibility & Pattern Linter
   * ------------------------------------------------------------------------ */
  function validateRE2Compatibility(ast, rawPattern, parseWarnings) {
    const issues = [];
    if (parseWarnings && parseWarnings.length) {
      for (const w of parseWarnings) {
        issues.push({
          severity: w.level === 'error' ? 'error' : 'warning',
          code: 'PARSE',
          title: 'Syntax Warning',
          detail: w.message
        });
      }
    }

    // Walk AST for RE2 incompatibilities & pattern best-practice hints
    function walk(node, parent) {
      if (!node) return;

      if (node.type === 'Group') {
        if (
          node.kind === 'lookahead' ||
          node.kind === 'negLookahead' ||
          node.kind === 'lookbehind' ||
          node.kind === 'negLookbehind'
        ) {
          issues.push({
            severity: 'error',
            code: 'RE2_LOOKAROUND',
            nodeId: node.id,
            title: 'Unsupported in RE2: Lookaround Assertion',
            detail: `Group "${serializeAST(node).slice(0, 40)}" uses lookahead/lookbehind, which RE2 engines reject.`
          });
        }
        walk(node.body, node);
      } else if (node.type === 'Escape') {
        if (node.code && node.code.startsWith('backref:')) {
          issues.push({
            severity: 'error',
            code: 'RE2_BACKREF',
            nodeId: node.id,
            title: 'Unsupported in RE2: Backreference',
            detail: `Backreference "${node.raw}" is not supported by RE2.`
          });
        }
      } else if (node.type === 'Quantifier') {
        if (node.symbol && node.symbol.endsWith('+') && node.symbol.length > 1) {
          issues.push({
            severity: 'error',
            code: 'RE2_POSSESSIVE',
            nodeId: node.id,
            title: 'Unsupported in RE2: Possessive Quantifier',
            detail: `Possessive quantifier "${node.symbol}" is not supported by RE2.`
          });
        }
        walk(node.body, node);
      } else if (node.type === 'Sequence') {
        const els = node.elements || [];
        // Check for leading `..*` (Dot followed immediately by Dot*)
        for (let i = 0; i < els.length - 1; i++) {
          if (
            els[i].type === 'Dot' &&
            els[i + 1].type === 'Quantifier' &&
            els[i + 1].body &&
            els[i + 1].body.type === 'Dot' &&
            els[i + 1].symbol === '*'
          ) {
            issues.push({
              severity: 'warning',
              code: 'LEADING_DOT_DOTSTAR',
              nodeId: els[i].id,
              fixAction: 'fixDotDotStar',
              title: 'Suspicious "..*" sequence (requires 1+ char before match)',
              detail:
                '"..*" is equivalent to ".+" and fails when the target text starts at index 0! Usually ".*" (or omitting leading ".*") is intended.'
            });
          }
        }
        // Check for unescaped dot before common extensions (.exe, .ps1, .dll, .bat, .cmd, .internal)
        for (let i = 0; i < els.length - 1; i++) {
          if (
            els[i].type === 'Dot' &&
            els[i + 1].type === 'Literal' &&
            /^(exe|ps1|dll|bat|cmd|msi|vbs|js|sys|internal|corp)\b/i.test(els[i + 1].value)
          ) {
            const ext = els[i + 1].value.match(/^[a-zA-Z0-9]+/)[0];
            issues.push({
              severity: 'info',
              code: 'UNESCAPED_EXT_DOT',
              nodeId: els[i].id,
              title: `Unescaped dot before "${ext}"`,
              detail: `Found ".${ext}" where "." matches any character (e.g. "X${ext}"). Escape as "\\.${ext}" to match a literal period.`
            });
          }
        }
        els.forEach((e) => walk(e, node));
      } else if (node.type === 'Alternation') {
        const seen = new Set();
        node.branches.forEach((b) => {
          const s = serializeAST(b);
          if (s === '') {
            issues.push({
              severity: 'warning',
              code: 'EMPTY_ALT_BRANCH',
              nodeId: node.id,
              title: 'Empty alternation branch "(|...)"',
              detail: 'An empty "|" branch makes the entire group optional and can accidentally match everything if at top level.'
            });
          } else if (seen.has(s)) {
            issues.push({
              severity: 'info',
              code: 'DUPLICATE_BRANCH',
              nodeId: b.id,
              title: 'Duplicate alternation branch',
              detail: `Branch "${s.slice(0, 50)}" appears more than once in the same group.`
            });
          }
          seen.add(s);
          walk(b, node);
        });
      }
    }

    walk(ast, null);

    // Check raw Windows drive letter in NT Device path patterns
    if (/\\Device\\HarddiskVolume/i.test(rawPattern) && /[A-Za-z]:\\\\/.test(rawPattern)) {
      issues.push({
        severity: 'info',
        code: 'MIXED_PATH_FORMATS',
        title: 'Mixed Drive Letter (C:\\) and NT Device Paths',
        detail: 'Pattern mixes "C:\\" style paths and "\\Device\\HarddiskVolume" paths. Note: NT Device path fields exclusively use "\\Device\\HarddiskVolume..." while command-line fields typically use drive letters or UNC paths.'
      });
    }

    return issues;
  }

  /* ------------------------------------------------------------------------
   * Tree Manipulation Utilities (Find, Replace, Delete, Insert Branch by ID)
   * ------------------------------------------------------------------------ */
  function findNodeById(root, targetId, parent, indexInParent) {
    if (!root) return null;
    if (root.id === targetId) {
      return { node: root, parent: parent || null, index: indexInParent ?? -1 };
    }
    if (root.type === 'Group' || root.type === 'Quantifier') {
      return findNodeById(root.body, targetId, root, 0);
    }
    if (root.type === 'Sequence') {
      for (let i = 0; i < root.elements.length; i++) {
        const res = findNodeById(root.elements[i], targetId, root, i);
        if (res) return res;
      }
    }
    if (root.type === 'Alternation') {
      for (let i = 0; i < root.branches.length; i++) {
        const res = findNodeById(root.branches[i], targetId, root, i);
        if (res) return res;
      }
    }
    return null;
  }

  function replaceNodeById(root, targetId, replacementNode) {
    if (!root) return root;
    if (root.id === targetId) return replacementNode;

    const cloned = Object.assign({}, root);
    if (cloned.type === 'Group' || cloned.type === 'Quantifier') {
      cloned.body = replaceNodeById(cloned.body, targetId, replacementNode);
    } else if (cloned.type === 'Sequence') {
      cloned.elements = cloned.elements.map((el) =>
        replaceNodeById(el, targetId, replacementNode)
      );
      cloned.elements = coalesceLiteralsInSequence(cloned.elements);
    } else if (cloned.type === 'Alternation') {
      cloned.branches = cloned.branches.map((b) =>
        replaceNodeById(b, targetId, replacementNode)
      );
    }
    return cloned;
  }

  function deleteNodeById(root, targetId) {
    if (!root) return root;
    if (root.id === targetId) return Nodes.sequence([]);

    const cloned = Object.assign({}, root);
    if (cloned.type === 'Group' || cloned.type === 'Quantifier') {
      if (cloned.body && cloned.body.id === targetId) {
        return Nodes.sequence([]);
      }
      cloned.body = deleteNodeById(cloned.body, targetId);
      return cloned;
    }
    if (cloned.type === 'Sequence') {
      cloned.elements = cloned.elements
        .filter((el) => el.id !== targetId)
        .map((el) => deleteNodeById(el, targetId))
        .filter((el) => !(el.type === 'Sequence' && el.elements.length === 0));
      cloned.elements = coalesceLiteralsInSequence(cloned.elements);
      if (cloned.elements.length === 1) return cloned.elements[0];
      return cloned;
    }
    if (cloned.type === 'Alternation') {
      cloned.branches = cloned.branches
        .filter((b) => b.id !== targetId)
        .map((b) => deleteNodeById(b, targetId));
      if (cloned.branches.length === 1) return cloned.branches[0];
      return cloned;
    }
    return cloned;
  }

  function addSiblingBranchAtNode(root, targetId, newBranchAst, preferNonCapturing) {
    const found = findNodeById(root, targetId);
    if (!found) {
      // Fallback: add at top level
      if (root.type === 'Alternation') {
        const copy = cloneAST(root, true);
        copy.branches.push(newBranchAst);
        return copy;
      }
      return Nodes.alternation([cloneAST(root, true), newBranchAst]);
    }

    const target = found.node;
    // If target IS an Alternation, append to its branches
    if (target.type === 'Alternation') {
      const updated = Object.assign({}, target, {
        branches: [...target.branches, newBranchAst]
      });
      return replaceNodeById(root, target.id, updated);
    }
    // If target is a Group whose body is an Alternation, append to body's branches
    if (target.type === 'Group' && target.body && target.body.type === 'Alternation') {
      const updatedBody = Object.assign({}, target.body, {
        branches: [...target.body.branches, newBranchAst]
      });
      const updatedGroup = Object.assign({}, target, { body: updatedBody });
      return replaceNodeById(root, target.id, updatedGroup);
    }
    // If target's immediate parent is an Alternation, append to parent's branches
    if (found.parent && found.parent.type === 'Alternation') {
      const updatedParent = Object.assign({}, found.parent, {
        branches: [...found.parent.branches, newBranchAst]
      });
      return replaceNodeById(root, found.parent.id, updatedParent);
    }
    // Otherwise convert target into a Group(Alternation([target, newBranchAst]))
    const alt = Nodes.alternation([cloneAST(target, true), newBranchAst]);
    const wrapped =
      found.parent && found.parent.type === 'Group'
        ? alt
        : Nodes.group(alt, preferNonCapturing ? 'noncapturing' : 'capturing');
    return replaceNodeById(root, target.id, wrapped);
  }

  /* ------------------------------------------------------------------------
   * Alphabetical Flat Pattern Expander
   * Expands nested Alternations (and optionally `?` optional groups) into
   * individual, sorted one-per-line regex patterns while preserving CharClasses
   * (`[1-9]`), wildcards (`.*`), and escapes (`\s+`, `\.`).
   * ------------------------------------------------------------------------ */
  function expandPatternCombinations(root, options) {
    const opts = Object.assign(
      {
        expandOptionals: true,
        unescapeDisplay: false,
        stripOuterWildcards: false,
        maxCombinations: 10000
      },
      options || {}
    );

    if (!root) {
      return { lines: [], totalCount: 0, truncated: false };
    }

    let truncated = false;
    const maxLimit = opts.maxCombinations || 10000;

    // Optionally unwrap leading/trailing `..*` or `.*` wrappers so list focuses on core items
    let targetRoot = root;
    if (opts.stripOuterWildcards && root.type === 'Sequence') {
      const els = root.elements.slice();
      // Strip leading `.` + `.*` or `.*`
      while (
        els.length > 1 &&
        (els[0].type === 'Dot' ||
          (els[0].type === 'Quantifier' && els[0].body && els[0].body.type === 'Dot'))
      ) {
        els.shift();
      }
      // Strip trailing `.*`
      while (
        els.length > 1 &&
        els[els.length - 1].type === 'Quantifier' &&
        els[els.length - 1].body &&
        els[els.length - 1].body.type === 'Dot'
      ) {
        els.pop();
      }
      targetRoot = els.length === 1 ? els[0] : Nodes.sequence(els);
    }

    function expandNode(node) {
      if (!node) return [''];

      switch (node.type) {
        case 'Literal':
          return [
            opts.unescapeDisplay
              ? node.value || ''
              : node.raw !== undefined
              ? node.raw
              : escapeLiteralString(node.value || '')
          ];
        case 'Dot':
          return ['.'];
        case 'Anchor':
        case 'Escape':
        case 'CharClass':
          return [node.raw];

        case 'Group': {
          if (node.kind === 'inlineFlag') {
            return ['(?' + node.flags + ')'];
          }
          if (
            node.kind === 'lookahead' ||
            node.kind === 'negLookahead' ||
            node.kind === 'lookbehind' ||
            node.kind === 'negLookbehind'
          ) {
            return [serializeAST(node)];
          }
          // Expand inner body directly without keeping wrapper `(...)` around expanded single branch!
          return expandNode(node.body);
        }

        case 'Quantifier': {
          // Optional `?` (min=0, max=1) on a Group, Alternation, or multi-token Sequence:
          // e.g. `(\s+\(x86\))?`, `(System32|SysWOW64|WinSxS)?`, `(\.internal)?`
          const isOptionalGroupOrAlt =
            !node.lazy &&
            node.symbol === '?' &&
            node.body &&
            (node.body.type === 'Group' ||
              node.body.type === 'Alternation' ||
              node.body.type === 'Sequence');

          if (isOptionalGroupOrAlt) {
            if (opts.expandOptionals) {
              const presentList = expandNode(node.body);
              return combineBranches(['', ...presentList]);
            }
            // Keep optional intact if expandOptionals is OFF, UNLESS it contains an inner alternation,
            // or serialize as compact optional group:
            return [serializeAST(node)];
          }

          // Other quantifiers (`*`, `+`, `{m,n}`, or single-char `?` like `https?` / `.?`): keep intact!
          return [serializeAST(node)];
        }

        case 'Alternation': {
          const all = [];
          for (const branch of node.branches || []) {
            const sub = expandNode(branch);
            for (const item of sub) {
              all.push(item);
              if (all.length >= maxLimit) {
                truncated = true;
                return all;
              }
            }
          }
          return all.length > 0 ? all : [''];
        }

        case 'Sequence': {
          let acc = [''];
          for (const el of node.elements || []) {
            const parts = expandNode(el);
            const next = [];
            for (const prefix of acc) {
              for (const suffix of parts) {
                next.push(prefix + suffix);
                if (next.length >= maxLimit) {
                  truncated = true;
                  break;
                }
              }
              if (truncated) break;
            }
            acc = next;
          }
          return acc;
        }

        default:
          return [serializeAST(node)];
      }
    }

    function combineBranches(arr) {
      const seen = new Set();
      const out = [];
      for (const s of arr) {
        if (!seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      }
      return out;
    }

    const rawExpanded = expandNode(targetRoot);

    // Deduplicate & sort alphabetically (case-insensitive primary sort, deterministic case-sensitive tie-breaker)
    const uniqueSet = new Set();
    for (const line of rawExpanded) {
      if (line !== '') uniqueSet.add(line);
    }

    const sortedLines = Array.from(uniqueSet).sort((a, b) => {
      const cmp = a.localeCompare(b, undefined, { sensitivity: 'base' });
      return cmp !== 0 ? cmp : a < b ? -1 : a > b ? 1 : 0;
    });

    return {
      lines: sortedLines,
      totalCount: sortedLines.length,
      truncated
    };
  }

  // Export public API
  RegexApp.AST = {
    Nodes,
    nextId,
    resetIds,
    cloneAST,
    escapeLiteralChar,
    escapeLiteralString,
    parseRegex,
    serializeAST,
    prettyPrintAST,
    flattenSequenceElements,
    splitLiteralIntoTokens,
    tokenizeSequence,
    coalesceLiteralsInSequence,
    buildSequenceFromTokens,
    groupSequenceForDisplay,
    isExecutableExtensionCard,
    isFolderFollowingCard,
    formatNodeDisplayText,
    validateRE2Compatibility,
    findNodeById,
    replaceNodeById,
    deleteNodeById,
    addSiblingBranchAtNode,
    expandPatternCombinations
  };
})();
