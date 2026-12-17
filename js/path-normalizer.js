/* ==========================================================================
 * RegexApp - Path & Command Normalizer
 * Converts pasted raw literal paths/commands (or wildcards) into clean
 * RE2-compatible regex strings & AST sequences.
 * ========================================================================== */
(function () {
  'use strict';

  const RegexApp = (window.RegexApp = window.RegexApp || {});
  const AST = RegexApp.AST;

  /**
   * Normalizes a single user-provided line into a regex string ready for AST parsing.
   *
   * options:
   *   mode: 'literal' | 'regex'
   *   driveToHarddisk: boolean      // C:\... -> \Device\HarddiskVolume[1-9]\...
   *   volumeClass: string           // default '[1-9]', optional '[0-9]+'
   *   programFilesFlex: boolean     // Program Files / Program Files (x86) -> Program\s+Files(\s+\(x86\))?
   *   uncToMup: boolean             // \\server\share -> \Device\Mup\server\share
   *   wildcardStar: boolean         // treat '*' in literal mode as '.*' (or '[^\\]*' if singleSegmentStar)
   *   flexibleSpaces: boolean       // collapse multiple spaces into \s+
   *   preferNonCapturing: boolean   // use (?:...) when generating optional groups
   */
  function normalizeInputItem(rawText, options) {
    const opts = Object.assign(
      {
        mode: 'literal',
        driveToHarddisk: true,
        volumeClass: '[1-9]',
        programFilesFlex: true,
        uncToMup: true,
        wildcardStar: false,
        flexibleSpaces: false,
        preferNonCapturing: false
      },
      options || {}
    );

    const trimmed = String(rawText || '').trim();
    if (!trimmed) return { regex: '', notes: [] };

    if (opts.mode === 'regex') {
      return { regex: trimmed, notes: ['Used directly as raw regex fragment'] };
    }

    const notes = [];
    let working = trimmed;
    const grpOpen = opts.preferNonCapturing ? '(?:' : '(';

    // Placeholders using private Unicode markers so escaping won't touch injected regex fragments
    const placeholders = [];
    function addPlaceholder(regexFragment) {
      const key = `\uE000${placeholders.length}\uE001`;
      placeholders.push({ key, regexFragment });
      return key;
    }

    // 1. Already an NT Device path? Keep `\Device\HarddiskVolume3\` generalized if driveToHarddisk is enabled
    if (opts.driveToHarddisk && /^\\Device\\HarddiskVolume\d+\\/i.test(working)) {
      const volPh = addPlaceholder(`\\\\Device\\\\HarddiskVolume${opts.volumeClass || '[1-9]'}\\\\`);
      working = working.replace(/^\\Device\\HarddiskVolume\d+\\/i, volPh);
      notes.push(`Generalized HarddiskVolume number to ${opts.volumeClass || '[1-9]'}`);
    } else if (opts.driveToHarddisk && /^[A-Za-z]:\\/.test(working)) {
      // C:\... -> \Device\HarddiskVolume[1-9]\...
      const drive = working.slice(0, 3);
      const volPh = addPlaceholder(`\\\\Device\\\\HarddiskVolume${opts.volumeClass || '[1-9]'}\\\\`);
      working = volPh + working.slice(3);
      notes.push(`${drive} → \\Device\\HarddiskVolume${opts.volumeClass || '[1-9]'}\\`);
    }

    // 2. UNC path \\server\share -> \Device\Mup\server\share
    if (opts.uncToMup && /^\\\\[^\\]+/.test(working)) {
      const mupPh = addPlaceholder('\\\\Device\\\\Mup\\\\');
      working = mupPh + working.slice(2);
      notes.push('UNC \\\\ → \\Device\\Mup\\');
    }

    // 3. Program Files / Program Files (x86) -> Program\s+Files(\s+\(x86\))?
    if (opts.programFilesFlex) {
      const pfRegex = /\\Program Files(?: \(x86\))?(?=\\|$)/gi;
      if (pfRegex.test(working)) {
        const pfPh = addPlaceholder(`\\\\Program\\s+Files${grpOpen}\\s+\\(x86\\))?`);
        working = working.replace(/\\Program Files(?: \(x86\))?(?=\\|$)/gi, pfPh);
        notes.push('Program Files → Program\\s+Files(\\s+\\(x86\\))?');
      } else if (/^Program Files(?: \(x86\))?(?=\\|$)/i.test(working)) {
        const pfPh = addPlaceholder(`Program\\s+Files${grpOpen}\\s+\\(x86\\))?`);
        working = working.replace(/^Program Files(?: \(x86\))?(?=\\|$)/i, pfPh);
        notes.push('Program Files → Program\\s+Files(\\s+\\(x86\\))?');
      }
    }

    // 4. Optional wildcard `*` in literal input -> `.*`
    if (opts.wildcardStar && working.includes('*')) {
      const starPh = addPlaceholder('.*');
      working = working.split('*').join(starPh);
      notes.push('Wildcard * → .*');
    }

    // 5. Escape remaining literal substrings while restoring placeholders untouched
    let escaped = '';
    let idx = 0;
    while (idx < working.length) {
      const phStart = working.indexOf('\uE000', idx);
      if (phStart === -1) {
        escaped += escapeSegment(working.slice(idx), opts.flexibleSpaces);
        break;
      }
      if (phStart > idx) {
        escaped += escapeSegment(working.slice(idx, phStart), opts.flexibleSpaces);
      }
      const phEnd = working.indexOf('\uE001', phStart);
      if (phEnd === -1) {
        escaped += escapeSegment(working.slice(phStart), opts.flexibleSpaces);
        break;
      }
      const phIdx = parseInt(working.slice(phStart + 1, phEnd), 10);
      escaped += placeholders[phIdx] ? placeholders[phIdx].regexFragment : '';
      idx = phEnd + 1;
    }

    return { regex: escaped, notes };
  }

  function escapeSegment(str, flexibleSpaces) {
    if (!flexibleSpaces) {
      return AST.escapeLiteralString(str);
    }
    return str
      .split(/(\s+)/)
      .map((part) => (/^\s+$/.test(part) ? '\\s+' : AST.escapeLiteralString(part)))
      .join('');
  }

  // Auto-detect sensible defaults based on existing pattern style!
  function detectPatternConventions(rawPattern) {
    const pat = String(rawPattern || '');
    const usesNtDevice = /\\Device\\HarddiskVolume/i.test(pat);
    const usesMup = /\\Device\\Mup\\/i.test(pat);
    const usesDriveLetter = /[A-Za-z]:\\\\/.test(pat) && !usesNtDevice;
    const usesNonCapturing = /\(\?:/.test(pat);
    const usesProgramFilesFlex = /Program\\s\+Files/.test(pat);
    const volumeMatch = pat.match(/HarddiskVolume(\[[^\]]+\]|\\d\+)/i);

    return {
      usesNtDevice,
      usesMup,
      usesDriveLetter,
      usesNonCapturing,
      usesProgramFilesFlex,
      volumeClass: volumeMatch ? volumeMatch[1] : '[1-9]'
    };
  }

  RegexApp.Normalizer = {
    normalizeInputItem,
    detectPatternConventions
  };
})();
