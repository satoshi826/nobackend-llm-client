// The command lines the shell is compared on with real bash: those models ran in the bash experiment (AX sessions of
// 2026-12-01), then the edges around them. Each runs in a working folder holding `files`. The reference is what CI
// has (Ubuntu 24.04: bash 5.2, GNU coreutils 9.4, grep 3.11, sed 4.9); older coreutils word a few errors otherwise.
import type { Files } from './run';

export interface Case {
  line: string;
  files?: Files;
  /**
   * What is not compared, and `why`: 'stderr' compares only whether something was printed there (the words differ),
   * 'files' leaves out the files left
   */
  loose?: ('stderr' | 'files')[];
  why?: string;
}

/** The working-folder scene of the AX tests */
export const SALES: Files = {
  'data/sales.csv': 'date,region,amount\n2026-11-02,north,1200\n2026-11-09,south,850\n2026-11-16,north,430\n2026-11-23,east,990\n',
  'index.html': '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Sales report</title></head>\n<body>\n<h1>Sales report</h1>\n<nav><a href="notes.md">Notes</a> <a href="data/sales.csv">Data</a></nav>\n</body>\n</html>\n',
  'scripts/summarize.js': "const fs = require('fs');\nconsole.log(1);\n",
  'notes.md': '# Notes\n\n- November figures are final.\n- East started on the 20th.\n'
};

/** The weekly-notes scene: names with spaces */
export const WEEKLY: Files = Object.fromEntries([
  ...['02', '09', '16', '23', '30'].map((d, i) => [`2026-11-${d} Weekly.md`, `# Weekly 2026-11-${d}\n\n- Status of the sales report.\n- Next steps for week ${i + 1}.\n`]),
  ['README.md', '# Team notes\n\nOne file per weekly meeting.\n']
]);

/** Edges: hidden files, spaces, nested and empty folders, a file with no newline at its end, text in other scripts */
export const MIXED: Files = {
  'a.txt': 'apple\nbanana\ncherry\napple pie\n',
  'b.txt': 'one\ntwo\nthree',
  'my file.txt': 'spaced\n',
  '.hidden': 'secret\n',
  'dir/x.md': '# X\nfoo bar\n',
  'dir/sub/y.md': '# Y\nfoo\n',
  'empty/': '',
  'nums.txt': '10\n9\n100\n-3\n2.5\n1K\n2M\n',
  'words.txt': 'b a\nA b\na c\nb a\nB a\n',
  'utf8.txt': 'naïve café\n日本語\n'
};

/** Bytes to see: control characters, a carriage return, a tab, and a long run of zero bytes */
export const BYTES: Files = {
  'ctl.txt': 'tab\there\r\nbell\u0007 esc\u001b[0m del\u007f é\n\u0000end',
  zeros: '\u0000'.repeat(64)
};

export const CASES: Case[] = [
  // ---- From the experiment ----
  { line: 'head -5 data/sales.csv; echo; wc -l data/sales.csv', files: SALES },
  { line: 'ls -R; wc -l data/sales.csv', files: SALES },
  { line: 'ls -la data >/dev/null && head -n 5 data/sales.csv && wc -l data/sales.csv', files: SALES },
  { line: 'tail -n +2 data/sales.csv | cut -d, -f2 | sort | uniq -c', files: SALES },
  { line: 'tail -n +2 data/sales.csv | sort -t, -k3,3nr | head -n 1', files: SALES },
  { line: 'find . -type f | sort', files: SALES },
  { line: 'mkdir -p archive && mv notes.md archive/ && cp data/sales.csv data/copy.csv && echo hello > hello.txt && rm scripts/summarize.js', files: SALES },
  { line: 'for f in *" Weekly.md"; do d="${f%% Weekly.md}"; mv "$f" "${d}-weekly.md"; done && ls', files: WEEKLY },
  { line: 'for f in 2026-11-02 2026-11-09 2026-11-16 2026-11-23 2026-11-30; do mv "$f Weekly.md" "$f-weekly.md"; done && ls', files: WEEKLY },
  { line: 'for f in *Weekly.md; do mv "$f" "$(echo "$f" | sed \'s/ Weekly/-weekly/\')"; done; ls', files: WEEKLY },
  { line: 'mkdir -p weekly && mv "2026-11-02 Weekly.md" "2026-11-09 Weekly.md" "2026-11-16 Weekly.md" "2026-11-23 Weekly.md" "2026-11-30 Weekly.md" weekly/ && ls weekly && ls', files: WEEKLY },
  { line: 'cat data/sales.csv && echo --- && which nosuch3 nosuch || echo \'no nosuch on path\'', files: SALES },

  // ---- Globs ----
  { line: 'echo *.none', files: MIXED },
  { line: 'ls *.none', files: MIXED },
  { line: 'cat *.none', files: MIXED },
  { line: 'echo *', files: MIXED },
  { line: 'echo .*', files: MIXED },
  { line: 'echo */*.md', files: MIXED },
  { line: 'echo **/*.md', files: MIXED },
  { line: 'echo [ab].txt ?.txt [!a]*.txt', files: MIXED },
  { line: 'echo [[:upper:]]* [[:digit:]]*', files: WEEKLY },
  { line: 'for f in *.txt; do echo "[$f]"; done', files: MIXED },
  { line: 'for f in $(ls); do echo "[$f]"; done', files: MIXED },
  { line: 'echo dir/*/', files: MIXED },
  { line: 'x="*.txt"; echo $x; echo "$x"', files: MIXED },
  { line: "echo '*.txt' \\*.txt", files: MIXED },

  // ---- Quoting and expansion ----
  { line: 'cat "my file.txt"; cat my\\ file.txt; cat \'my file.txt\'', files: MIXED },
  { line: 'cat my file.txt', files: MIXED },
  { line: 'f="my file.txt"; wc -l "$f"; wc -l $f', files: MIXED },
  { line: "echo $'a\\tb\\n' \"a\\tb\" 'a\\tb'" },
  { line: 'a=1; b="$a $a"; echo "$b" ${b} ${#b} ${c:-none} ${c-x} ${a:+set}' },
  { line: 'f=archive/report.final.csv; echo ${f#*/} ${f##*/} ${f%.*} ${f%%.*} ${f/report/r} ${f//[aeiou]/_}' },
  { line: 'f="2026-11-02 Weekly.md"; echo "${f// /-}" "${f,,}" "${f^^}" "${f:0:10}" "${f: -9}" "${f:5:2}"' },
  { line: 'echo {a,b}{1,2} x{1..4}y {05..10} {a..e..2} {x} {}' },
  { line: 'echo ~ ~/x "~"' },
  { line: 'echo $((1 + 2 * 3)) $((7 / 2)) $((7 % 3)) $((2 ** 10)) $((-5 / 2)) $(( (1+2) * 3 ))' },
  { line: 'i=0; while [ $i -lt 3 ]; do i=$((i + 1)); echo $i; done' },
  { line: 'for ((i = 0; i < 3; i++)); do echo "i=$i"; done; ((x = 5 * 2)); echo $x' },
  { line: 'n=3; let n++; echo $n; (( n > 3 )) && echo big' },
  { line: 'echo "$(echo hi)" `echo there` "$(echo "nested $(echo deep)")"' },
  { line: 'x=$(false); echo $?; y=$(printf "a\\n\\n\\n"); echo "[$y]"' },
  { line: 'echo $UNSET_THING; echo "[$UNSET_THING]"; echo ${UNSET_THING:?missing}; echo after' },
  { line: 'IFS=,; x="a,b,,c"; for p in $x; do echo "[$p]"; done' },
  { line: 'set -u; echo $nope; echo after' },
  { line: 'echo "a\nb"; echo -e "a\nb"; echo -n x; echo -ne "y\\tz\\n"; echo -- -n' },

  // ---- Missing files ----
  { line: 'cat nope.txt; echo $?', files: MIXED },
  { line: 'head nope.txt; tail nope.txt; wc -l nope.txt; echo $?', files: MIXED },
  { line: 'grep foo nope.txt; echo $?', files: MIXED },
  { line: 'sort nope.txt; echo $?; uniq nope.txt; cut -f1 nope.txt; echo $?', files: MIXED },
  { line: 'cat a.txt nope.txt b.txt; echo " $?"', files: MIXED },
  { line: 'cat dir; head dir; wc dir; echo $?', files: MIXED },
  { line: 'ls nope dir; echo $?', files: MIXED },
  { line: 'cd nope; echo $?; cd a.txt; cd dir && pwd && cd sub && pwd && cd - && cd .. && pwd', files: MIXED },
  { line: 'cat < nope.txt; echo $?', files: MIXED },
  { line: 'cat a.txt/x; ls a.txt/', files: MIXED },

  // ---- Pipes ----
  { line: 'cat a.txt | grep apple | wc -l', files: MIXED },
  { line: 'grep -o "[a-z]*" a.txt | sort | uniq -c | sort -rn | head -3', files: MIXED },
  { line: 'cat words.txt | sort | uniq', files: MIXED },
  { line: 'sort words.txt | uniq -c; sort -f words.txt; sort -u words.txt', files: MIXED },
  { line: 'sort -n nums.txt; sort -rn nums.txt; sort -h nums.txt', files: MIXED },
  { line: 'sort -k2 words.txt; sort -k2,2 -k1,1r words.txt; sort -t" " -k2 words.txt', files: MIXED },
  { line: 'seq 10 | head -3 | tail -1; seq 5 | tac | head -2; seq 100 | wc -l', files: MIXED },
  { line: 'cat b.txt | wc; wc -l b.txt; wc -c < b.txt; wc a.txt b.txt', files: MIXED },
  { line: 'wc -m utf8.txt; wc -c utf8.txt; wc -w utf8.txt', files: MIXED },
  { line: 'false | true; echo $?; true | false; echo $?; set -o pipefail; false | true; echo $?' },
  { line: 'echo hi | cd dir; pwd; echo x | read v; echo "[$v]"', files: MIXED },
  { line: 'printf "a\\nb\\nc\\n" | while read -r line; do echo "<$line>"; done' },
  { line: 'while IFS=, read -r d r a; do echo "$r=$a"; done < data/sales.csv', files: SALES },
  { line: 'tail -n +2 data/sales.csv | while IFS=, read -r d r a; do total=$((total + a)); echo $total; done', files: SALES },
  { line: 'grep -c north data/sales.csv; grep -v north data/sales.csv | wc -l', files: SALES },
  { line: 'cut -d, -f2,3 data/sales.csv | tail -n +2 | sort -t, -k2 -n', files: SALES },
  { line: 'echo "a b c" | tr " " "\\n"; echo hello | tr a-z A-Z; echo "a  b   c" | tr -s " "; echo abc123 | tr -d 0-9; echo "a.b,c" | tr -cd "[:alpha:]"; echo' },
  { line: 'paste -d, data/sales.csv data/sales.csv | head -2; cut -d, -f1 data/sales.csv | paste -sd";"', files: SALES },

  // ---- Redirection ----
  { line: 'echo x > new/file.txt; echo $?; ls', files: MIXED },
  { line: 'mkdir -p new && echo x > new/file.txt && cat new/file.txt', files: MIXED },
  { line: 'echo one > o.txt; echo two >> o.txt; cat o.txt; cat a.txt > o.txt; cat o.txt' },
  { line: 'ls nope 2>/dev/null; echo $?; ls nope 2>&1 | wc -l; ls nope &> err.txt; cat err.txt; ls nope > out.txt 2>&1; cat out.txt', files: MIXED },
  { line: 'echo to-err >&2; echo both 1>&2 2>/dev/null' },
  { line: 'cat a.txt > a.txt; wc -c a.txt', files: MIXED },
  { line: 'sort a.txt > sorted.txt && cat sorted.txt', files: MIXED },
  { line: 'echo x > dir; echo $?', files: MIXED },
  { line: '> empty.txt; : > e2.txt; wc -c empty.txt e2.txt' },
  { line: 'cat <<EOF\nhome: $HOME\nsum: $((1+1))\n\\$literal\nEOF' },
  { line: "cat <<'EOF' > script.sh\necho $HOME `date`\nEOF\ncat script.sh" },
  { line: 'cat <<-EOF\n\tindented\n\tEOF\necho done' },
  { line: 'grep -c a <<< "a b a"; tr a-z A-Z <<< hi' },
  { line: 'for f in *.md; do echo "- $f"; done > index.txt; cat index.txt', files: WEEKLY },
  { line: '{ echo a; echo b; } > g.txt; (echo c; echo d) >> g.txt; cat g.txt' },
  { line: 'echo $(cat nope.txt 2>/dev/null) end', files: MIXED },

  // ---- Moving and copying ----
  { line: 'mv a.txt dir; ls dir', files: MIXED },
  { line: 'mv a.txt b.txt; cat b.txt; ls', files: MIXED },
  { line: 'mv a.txt b.txt nums.txt dir/ && ls dir', files: MIXED },
  { line: 'mv a.txt b.txt nowhere', files: MIXED },
  { line: 'mv a.txt b.txt words.txt', files: MIXED },
  { line: 'mv nope.txt dir; echo $?', files: MIXED },
  { line: 'mv dir dir/sub; echo $?', files: MIXED },
  { line: 'mv a.txt a.txt; echo $?; mv a.txt ./a.txt', files: MIXED },
  { line: 'mv dir renamed && ls renamed renamed/sub', files: MIXED },
  { line: 'mv dir empty && ls empty', files: MIXED },
  { line: 'mkdir -p d2/dir && touch d2/dir/z && mv dir d2; echo $?', files: MIXED },
  { line: 'mv empty a.txt; echo $?', files: MIXED },
  { line: 'mkdir -p x/a.txt; mv a.txt x; echo $?', files: MIXED },
  { line: 'mv -n a.txt b.txt; cat b.txt', files: MIXED },
  { line: 'mv -v a.txt c.txt', files: MIXED },
  { line: 'cp a.txt dir/ && cp a.txt c.txt && ls dir . ', files: MIXED },
  { line: 'cp dir dir2; echo $?; cp -r dir dir2 && ls -R dir2', files: MIXED },
  { line: 'cp -r dir empty && ls -R empty', files: MIXED },
  { line: 'cp -r dir dir/sub; echo $?', files: MIXED, loose: ['files'], why: 'cp copies what it can before it finds the folder in itself; the shell refuses before copying anything' },
  { line: 'cp a.txt a.txt; echo $?', files: MIXED },
  { line: 'cp a.txt nod/; echo $?; cp a.txt b.txt c.txt; echo $?', files: MIXED },
  // cp -n warns that -n may change (coreutils 9.4); the shell does not
  { line: 'cp -n a.txt b.txt 2>/dev/null; cat b.txt; cp a.txt b.txt; cat b.txt', files: MIXED },
  { line: 'cp a.txt b.txt dir/sub && ls dir/sub', files: MIXED },
  { line: 'cp nope.txt x; echo $?', files: MIXED },
  { line: 'cp *.txt dir && ls dir', files: MIXED },
  { line: 'cp', files: MIXED },
  { line: 'mv a.txt', files: MIXED },

  // ---- Removing ----
  { line: 'rm a.txt b.txt && ls', files: MIXED },
  { line: 'rm dir; echo $?', files: MIXED },
  { line: 'rm -r dir && ls', files: MIXED },
  { line: 'rm -rf dir nope; echo $?; rm nope; echo $?; rm -f nope; echo $?', files: MIXED },
  { line: 'rm -r .; rm -r ..; rm -rf ./; echo $?; ls | wc -l', files: MIXED },
  { line: 'rm -r /; echo $?', files: MIXED },
  { line: 'rm -d empty dir; echo $?; ls', files: MIXED },
  { line: 'rmdir empty dir nope; echo $?; ls', files: MIXED },
  { line: 'rm; echo $?; rm -f; echo $?', files: MIXED },
  { line: 'rm *.txt && ls', files: MIXED },
  { line: 'rm -v a.txt; rm -rv dir', files: MIXED },
  { line: 'rmdir -p dir/sub; echo $?; rm dir/sub/y.md; rmdir -p dir/sub; echo $?', files: MIXED },

  // ---- Making ----
  { line: 'mkdir a b/c; echo $?; mkdir -p b/c/d && ls -R b; mkdir b; echo $?', files: MIXED },
  { line: 'mkdir dir; mkdir -p dir; echo $?; mkdir -p a.txt/x; echo $?; mkdir a.txt; echo $?', files: MIXED },
  { line: 'mkdir -pv p/q; mkdir -v r', files: MIXED },
  { line: 'touch new.txt dir/new.md && ls dir && wc -c new.txt; touch nod/x; echo $?', files: MIXED },
  { line: 'touch a.txt && cat a.txt', files: MIXED },

  // ---- Finding ----
  { line: 'find . -name "*.md" | sort', files: MIXED },
  { line: 'find dir -type d | sort; find dir -type f | sort', files: MIXED },
  { line: 'find . -maxdepth 1 -type f | sort; find . -mindepth 2 | sort', files: MIXED },
  { line: 'find . -name "*.md" -maxdepth 1 | sort', files: WEEKLY },
  { line: 'find . -iname "*WEEKLY*" | sort', files: WEEKLY },
  { line: 'find . -path "./dir/*" | sort', files: MIXED },
  { line: 'find . -empty | sort; find . -size +20c -type f | sort; find . -size -2 -type f | sort', files: MIXED },
  { line: 'find . -not -name "*.txt" -type f | sort; find . \\( -name "a*" -o -name "b*" \\) | sort', files: MIXED },
  { line: 'find . -name "*.md" -exec wc -l {} \\; | sort', files: MIXED },
  { line: 'find . -name "*.md" -exec cat {} + | sort', files: MIXED },
  { line: 'find dir -name "*.md" -delete; find dir | sort', files: MIXED },
  { line: 'find . -name "*.md" -exec mv {} {}.bak \\; ; find . -name "*.bak" | sort', files: MIXED },
  { line: 'find nope; echo $?; find . -bogus; echo $?; find . -type q; find . -name', files: MIXED },
  { line: 'find dir/ | sort; find dir/sub', files: MIXED },
  { line: 'find . -name "*.md" -print0 | xargs -0 wc -l | sort', files: WEEKLY },
  { line: 'find . -name node_modules -prune -o -name "*.js" -print', files: { 'node_modules/x.js': '', 'src/a.js': '', 'b.js': '' } },

  // ---- grep ----
  { line: 'grep apple a.txt; grep -n an a.txt; grep -i APPLE a.txt; grep -c a a.txt; grep -v a a.txt', files: MIXED },
  { line: 'grep -w apple a.txt; grep -x apple a.txt; grep -o "an" a.txt; grep -l apple a.txt b.txt; grep -L apple a.txt b.txt', files: MIXED },
  { line: 'grep -E "^(apple|cherry)" a.txt; grep "^\\(apple\\|cherry\\)" a.txt; grep -F "a.p" a.txt; grep "a.p" a.txt; echo $?', files: MIXED },
  { line: 'grep -e apple -e one a.txt b.txt; grep -h apple a.txt b.txt; grep -H apple a.txt', files: MIXED },
  { line: 'grep -r foo . | sort; grep -r foo dir | sort; grep -rl foo | sort; grep -rn "# " --include="*.md" . | sort', files: MIXED },
  { line: 'grep -r foo --exclude-dir=sub . ; grep -rc foo dir | sort', files: MIXED },
  { line: 'grep foo dir; echo $?; grep -s foo nope; echo $?; grep -q apple a.txt nope; echo $?; grep -q zzz a.txt; echo $?', files: MIXED },
  { line: 'seq 20 | grep -C1 -e 5 -e 15; seq 10 | grep -A1 -B2 7; seq 10 | grep -m2 1', files: MIXED },
  { line: 'grep "[[:digit:]]\\{2,\\}" nums.txt; grep -E "[0-9]+\\.[0-9]" nums.txt; grep -P "\\d+K" nums.txt', files: MIXED },
  { line: 'grep -n "" b.txt; grep -c "" b.txt; grep "" empty 2>&1', files: MIXED },
  { line: 'grep café utf8.txt; grep -o "日本" utf8.txt', files: MIXED },
  { line: 'grep; echo $?; grep --bogus x a.txt; echo $?', files: MIXED, loose: ['stderr'], why: 'grep repeats its usage line after a bad option' },
  { line: 'grep -rn "North\\|east" --include=*.csv -i .', files: SALES },

  // ---- sed ----
  { line: 'sed s/apple/APPLE/ a.txt; sed "s/a/A/g" a.txt; sed -n 2p a.txt; sed -n "/an/p" a.txt; sed 1d a.txt', files: MIXED },
  { line: 'sed -n "2,3p" a.txt; sed "2,\\$d" a.txt; sed "/banana/,/cherry/d" a.txt; sed -n "\\$p" a.txt; sed "1!d" a.txt', files: MIXED },
  { line: 'sed -E "s/(a)(p+)/<\\2\\1>/g" a.txt; sed "s/\\(an\\)/[\\1]/2" a.txt; sed "s/a/&&/3" a.txt; sed "s|/|-|g" <<< "a/b/c"', files: MIXED },
  { line: 'sed -i "s/apple/pear/" a.txt && cat a.txt; sed -i.bak "s/one/1/" b.txt; cat b.txt b.txt.bak; ls', files: MIXED },
  { line: 'sed -i "s/sales report/revenue report/" *.md && grep -c revenue *.md', files: WEEKLY },
  { line: 'sed "2i\\inserted" a.txt; sed "\\$a\\appended" a.txt; sed "/cherry/c\\changed" a.txt; sed "2q" a.txt; sed -n "=" b.txt', files: MIXED },
  { line: 'sed -e "s/a/A/" -e "s/e/E/" a.txt; sed "s/a/A/;s/p/P/" a.txt; sed "y/abc/xyz/" a.txt', files: MIXED },
  { line: 'sed "s/x/y" a.txt; echo $?; sed "k" a.txt; echo $?; sed -n; echo $?', files: MIXED, loose: ['stderr'], why: 'sed prints its whole usage for no script, and counts the place of a script error otherwise' },
  { line: 'sed s/two/2/ b.txt | tail -c 6; printf "x" | sed p; printf "x" | sed -n p | wc -c', files: MIXED },
  { line: 'sed "s/ *$//; s/^#/##/" dir/x.md; sed -n "/^#/!p" dir/x.md; sed "0,/foo/s//FOO/" dir/x.md', files: MIXED },
  { line: 'sed "1~2d" a.txt; sed -n "2,+1p" a.txt; sed "N;s/\\n/ /" a.txt; sed "\\$!N;P;D" a.txt', files: MIXED },
  { line: 'sed "s/[aeiou]//g;s/\\.$//" a.txt; sed -E "s/^([a-z]+) ([a-z]+)$/\\2 \\1/" a.txt', files: MIXED },
  { line: 'sed -n "h;n;G;p" a.txt; sed "/apple/{s/apple/A/;s/pie/P/}" a.txt', files: MIXED },
  { line: 'sed "s/x/y/" nope.txt; echo $?; sed -i "s/x/y/" nope.txt; echo $?', files: MIXED },

  // ---- More text commands ----
  { line: 'head -n 2 a.txt b.txt; head -c 5 a.txt; echo; tail -n 1 a.txt b.txt; echo; tail -c 4 a.txt; tail -n +3 a.txt', files: MIXED },
  { line: 'head -n -1 a.txt; echo $?; head -0 a.txt; tail -n 0 a.txt; head -n x a.txt; echo $?', files: MIXED },
  { line: 'cat -n a.txt b.txt; echo; nl a.txt; nl -ba b.txt; tac b.txt; echo; tac a.txt', files: MIXED },
  { line: 'cut -c1-3 a.txt; cut -d" " -f1 a.txt; cut -d" " -f2 -s a.txt; cut -f1 -d, data/sales.csv | head -2; cut -d, -f2- data/sales.csv | head -2', files: { ...MIXED, ...SALES } },
  { line: 'cut a.txt; echo $?; cut -f0 a.txt; echo $?', files: MIXED, loose: ['stderr'], why: 'cut words its bad lists differently' },
  { line: 'uniq -c words.txt; sort words.txt | uniq -d; sort words.txt | uniq -u; uniq -i words.txt', files: MIXED },
  { line: 'printf "%s=%d\\n" a 1 b 2; printf "%5.2f|%-4s|%04d|%x|%o|%e\\n" 3.14159 ab 42 255 8 1234.5; printf "%s\\n"; printf "%c%c\\n" hello world' },
  { line: 'printf "%d\\n" abc 12x; echo $?; printf "no newline"; printf "%%|%b\\n" "a\\tb"' },
  { line: 'seq 3; seq 2 4; seq 1 2 7; seq 5 -1 3; seq -s, 4; seq -w 8 11; seq 0.5 0.5 2' },
  { line: 'echo hello | base64; echo aGVsbG8K | base64 -d; base64 b.txt; sha256sum a.txt b.txt; echo hi | sha256sum', files: MIXED },
  { line: 'echo hi | tee t1.txt t2.txt; echo more | tee -a t1.txt > /dev/null; cat t1.txt t2.txt' },
  { line: 'diff a.txt a.txt; echo $?; diff a.txt b.txt; echo $?; diff b.txt nums.txt; diff nope a.txt; echo $?', files: MIXED },
  { line: 'printf "a\\nb\\nc\\nd\\ne\\nf\\ng\\nh\\n" > p; printf "a\\nB\\nc\\nd\\ne\\nf\\ng\\nH\\ni\\n" > q; diff p q; diff -u p q; diff -q p q' },
  { line: 'basename /a/b/c.txt; basename /a/b/c.txt .txt; basename -s .md x.md y.md; basename /; dirname /a/b/c.txt; dirname c.txt; dirname /a; dirname a/b/', files: MIXED },
  { line: 'realpath a.txt dir/../b.txt; realpath nope/x; echo $?; realpath -m nope/x', files: MIXED },
  { line: 'xargs echo < a.txt; echo "a b c d e" | xargs -n2 echo; ls *.txt | xargs -I{} echo "file: {}"; echo | xargs echo none; echo | xargs -r echo none', files: MIXED },
  { line: 'ls *.md | xargs -I{} sh -c \'echo "{}" | tr a-z A-Z\'; find . -name "*.md" | sort | xargs -n1 basename', files: MIXED },
  { line: 'echo "a\'b" | xargs echo; echo $?' },
  { line: 'seq 3 | xargs nosuch; echo $?', loose: ['stderr'], why: 'xargs says a missing command is not there in its own words; the shell says "command not found"' },
  { line: 'ls; ls -a; ls -A; ls -1 dir; ls -d dir; ls -F; ls -p dir; ls -R dir; ls -r', files: MIXED },
  { line: 'ls dir a.txt empty; ls -S *.txt | head -3; ls -Sr *.txt | head -2', files: MIXED },
  { line: 'du -s dir >/dev/null; echo $?; du nope; echo $?', files: MIXED },
  { line: 'env -i x 2>/dev/null; FOO=bar env | grep FOO; export A=1; env | grep "^A="; A=2 sh -c \'echo $A\'' },

  // ---- Seeing the bytes: cat -A, od ----
  { line: 'cat -A b.txt a.txt; cat -A utf8.txt ctl.txt; cat -vET ctl.txt; cat -e ctl.txt; cat -t ctl.txt; cat -v ctl.txt; cat -T ctl.txt; cat -E b.txt', files: { ...MIXED, ...BYTES } },
  { line: 'cat -nA b.txt a.txt; cat -n b.txt b.txt; printf "x\\r\\n" | cat -A; cat --show-all b.txt; cat -A nope.txt; echo $?', files: { ...MIXED, ...BYTES } },
  { line: 'od b.txt; od -c ctl.txt; od -x b.txt; od -A x -t x1 utf8.txt; od -A d -t x1z ctl.txt; od -An -c a.txt', files: { ...MIXED, ...BYTES } },
  { line: 'od -t x1 -N 5 a.txt; od -j 3 -c b.txt; od -N 2 -j 1 -c b.txt; od -N 0x4 -c a.txt; od -N 010 -c a.txt; od -j 1k -c b.txt; echo $?', files: MIXED },
  { line: 'od -t d1 ctl.txt; od -t u1 ctl.txt; od -t o1 b.txt; od -b b.txt; od -t x2 b.txt; od -t x4 b.txt; od -t d2 ctl.txt; od -s b.txt; od -d b.txt; od -o b.txt; od -t x b.txt', files: { ...MIXED, ...BYTES } },
  { line: 'od -t x8 a.txt; od -t u8 a.txt; od -t d8 ctl.txt; od -t o4 a.txt; od -t dC b.txt; od -t uS -t xL a.txt', files: { ...MIXED, ...BYTES } },
  { line: 'od -c -x b.txt; od -t x1z -t c b.txt; od -t x2z b.txt; od -cx b.txt; od -An -tx1 -w8 a.txt; od -tx1z -w4 b.txt', files: MIXED },
  { line: 'od -c zeros; od -v -A x -t x1 zeros; od -c a.txt a.txt a.txt; od -c - b.txt < b.txt; printf "" | od -c; printf "" | od -A x -t x1z', files: { ...MIXED, ...BYTES } },
  { line: 'od -c nope.txt b.txt; echo $?; od -N x b.txt; echo $?; od -A z b.txt; echo $?; od -t q b.txt; echo $?', files: MIXED },

  // ---- Conditions and control ----
  { line: 'if [ -f a.txt ]; then echo file; fi; [ -d dir ] && echo dir; [ -e nope ] || echo none; [ -s empty.txt ] || echo emptyish; test -n "" ; echo $?', files: MIXED },
  { line: '[ 1 -lt 2 ] && echo lt; [ abc = abc ] && echo eq; [ a != b ] && echo ne; [ ! -f dir ] && echo notfile; [ -f a.txt -a -d dir ] && echo both', files: MIXED },
  { line: '[ x -lt 2 ]; echo $?; [ 1 = ]; echo $?; [ -f a.txt; echo $?', files: MIXED },
  { line: '[[ a.txt == *.txt ]] && echo glob; [[ "a b" == "a b" ]] && echo spaced; [[ abc =~ ^a(b)c$ ]] && echo re; [[ -n $x || 1 -eq 1 ]] && echo or; [[ 2 -gt 10 ]] || echo num' },
  { line: 'for f in a.txt dir nope; do if [ -d "$f" ]; then echo "$f dir"; elif [ -f "$f" ]; then echo "$f file"; else echo "$f none"; fi; done', files: MIXED },
  { line: 'case "x.md" in *.txt) echo txt;; *.md|*.markdown) echo md;; *) echo other;; esac; case 5 in [0-9]) echo digit;; esac' },
  { line: 'for i in 1 2 3 4 5; do [ $i = 2 ] && continue; [ $i = 4 ] && break; echo $i; done; echo end' },
  { line: 'for i in 1 2; do for j in a b; do [ $j = b ] && continue 2; echo $i$j; done; done' },
  { line: 'n=0; until [ $n -ge 3 ]; do n=$((n+1)); done; echo $n' },
  { line: 'set -e; echo a; false; echo b' },
  { line: 'set -e; if false; then echo no; fi; false && echo no; echo still; ! true; echo yes' },
  { line: 'set -euo pipefail; cat nope.txt | wc -l; echo unreached' },
  { line: 'echo a && false || echo b; true || echo c && echo d' },
  { line: '(exit 3); echo $?; (cd dir && pwd); pwd; { false; }; echo $?', files: MIXED },
  { line: 'exit 4; echo no' },
  { line: 'false; exit' },

  // ---- Commands that are not there, and those that say what is ----
  { line: 'nosuchcmd; echo $?' },
  { line: './nope.sh; echo $?' },
  { line: 'type cd echo if nosuch; echo $?' },
  { line: 'command -v echo cd; echo $?' },

  // ---- More edges ----
  { line: 'ls -a dir; ls -1R dir; ls -d */; ls -d dir/*', files: MIXED },
  { line: 'cat -n b.txt; echo; tail -n 2 b.txt; echo; tail -n 1 b.txt | wc -c', files: MIXED },
  { line: 'sort -t, -k2,2 -k3,3n data/sales.csv; sort -k1.6,1.7 data/sales.csv; sort -t, -k3 -n -r data/sales.csv | head -2', files: SALES },
  { line: 'printf "  b\n a\nc\n" | sort; printf "  b\n a\nc\n" | sort -b; printf "b 2\na 10\nc 1\n" | sort -k2n' },
  { line: 'printf "x\nx\n  y\n  y\nz\n" | uniq -c; printf "a\nA\n" | uniq -ic' },
  { line: 'tr "[:lower:]" "[:upper:]" < a.txt; tr -s "\n" < a.txt | wc -l; tr -d "\n" < a.txt; echo; echo "a-b_c" | tr "_-" "  "', files: MIXED },
  { line: 'cut -c1-3 a.txt; cut -c2 b.txt; cut -d" " -f2 utf8.txt', files: MIXED },
  { line: 'printf "%-10s|%5d|\n" name 42; printf "%s %s\n" a b c; printf "%5.1f%%\n" 12.345; printf "[%3s][%-3s]\n" abcd ef' },
  { line: 'seq 10 -2 1; seq 3 1; seq -s " " 5; echo' },
  { line: 'wc -l a.txt nope.txt b.txt; echo $?', files: MIXED },
  { line: 'grep -c apple a.txt b.txt; grep -n -A1 apple a.txt b.txt; grep -oi "A[a-z]" a.txt; grep -E "p{2}" a.txt; grep -w "pie" a.txt', files: MIXED },
  { line: 'grep "^$" notes.md | wc -l; grep -v "^#" notes.md; grep -c "^-" notes.md; grep -n "20th" notes.md', files: SALES },
  { line: 'sed "s#/#|#g" <<< "a/b"; sed -n "/banana/,/apple/p" a.txt; sed "/^$/d" notes.md; sed "s///|/g" <<< "x/y"; sed "s/\\//|/g" <<< "x/y"; sed "s/a/[&]/" a.txt', files: { ...MIXED, ...SALES } },
  { line: 'find . -type f -name "*.txt" -exec grep -l apple {} +; find . -name "*.md" -type f | xargs grep -c foo | sort', files: MIXED },
  { line: 'ls *.txt | xargs -n1 echo -; echo a b | xargs -I % echo "[%] [%]"', files: MIXED },
  { line: 'x=4; echo $((x * 2)) $((x++)) $x $((++x)) $((x += 3)) $((x > 5 ? 1 : 0)) $((2**3**2)) $((10/3)) $((0x10)) $((010))' },
  { line: 'f=archive; echo ${#f} ${f%.*} ${f#*.} "${f:2}" "${f::3}"' },
  { line: 'for f in *.txt; do mv "$f" "${f%.txt}.md"; done; ls', files: MIXED },
  { line: 'mv dir/* . && ls && ls dir', files: MIXED },
  { line: 'rm -r dir/* && ls dir; echo $?', files: MIXED },
  { line: 'touch "a b.txt" && ls && rm "a b.txt" && ls | wc -l', files: MIXED },
  { line: 'cp -r dir/. copy && ls -R copy; cp -r dir/ copy2 && ls copy2', files: MIXED },
  { line: 'x=""; test -z "$x" && echo empty; [ "$x" == "" ] && echo eq; [ -n ] && echo one-arg; [ ] || echo none; [ ! ] && echo bang' },
  { line: 'for f in $(find . -name "*.md" | sort); do echo "$f"; done', files: MIXED },
  { line: 'echo {a,b}.txt; echo {a,b}*.txt; echo x{,-copy}.md', files: MIXED },
  { line: 'cat <<< $(echo hi there); y=$(< a.txt); echo "$y" | wc -l; echo "$(<b.txt)"', files: MIXED },
  { line: 'case Yes in [Yy]*) echo yes;; *) echo no;; esac; case "" in "") echo empty;; esac' },
  { line: 'while read -r a b; do echo "$a|$b"; done <<< "x y z"; echo "  a  b  " | while read x; do echo "[$x]"; done; echo "  a  b  " | while IFS= read -r x; do echo "[$x]"; done' },
  { line: 'read -r a b <<< "1 2 3"; echo "$a/$b"; read x < /dev/null; echo $?; echo "[$x]"' },
  { line: 'printf "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn\n" > p; sed "2s/b/B/;13s/m/M/" p > q; diff p q; diff -u p q; printf "x\n" > r; diff p r | head -3' },
  { line: 'printf "a\nb\n" > p; printf "b\nc\n" > q; diff p q; diff -u p q; printf "" > e; diff e p; diff -u e p' },
  { line: 'echo "$(echo "a   b")" $(echo "a   b"); echo "$(printf "%s-" 1 2 3)"' },
  { line: 'realpath . dir; basename "$PWD"; dirname "$PWD/x"', files: MIXED },
  { line: `echo -e "a\\\\tb" "\\x41\\u00e9"; echo "\\$HOME" '$HOME' "\\"q\\""` },
  { line: 'ls | head -2; ls | tail -1; ls -t >/dev/null; ls -r | head -1', files: MIXED },
  { line: 'mkdir -p a/b/c && touch a/b/c/d.txt a/top.txt && find a | sort && rm -r a && ls' },
  { line: 'echo hi > "out file.txt"; cat out\\ file.txt; ls *file*', files: MIXED },
  { line: 'grep -rl apple --include="*.txt" . | sort; grep -r --exclude="*.md" foo . ; echo $?', files: MIXED },
  { line: 'head -n 3 *.md | head -5; tail -q -n 1 dir/x.md dir/sub/y.md', files: MIXED },
  { line: 'cat a.txt b.txt | sort | uniq | wc -l; cat a.txt - b.txt < nums.txt | wc -l', files: MIXED },
  { line: 'echo "x,y" | cut -d, -f3; echo "x" | cut -d, -f1; echo "a:b:c" | cut -d: -f1,3 --output-delimiter=" "' },
  { line: `export X=1; bash -c 'echo $X $0 $1' name arg; sh -c 'echo "$#: $@"' n a b; bash -c "exit 7"; echo $?` },

  { line: `sort -u -k2,2 words.txt; sort -r words.txt; sort -rf words.txt; sort -k2 -u words.txt`, files: MIXED },
  { line: `sort words.txt | uniq -cd; sort -n -k1 nums.txt | head -2; sort -o words.txt words.txt; cat words.txt`, files: MIXED },
  { line: `find . -name "*.md" -exec sh -c 'echo "<$1>"' _ {} \\; | sort; find . -name "*.txt" -print0 | xargs -0 -n1 basename | sort`, files: MIXED },
  { line: `printf "a\nb" | while read -r l; do echo "[$l]"; done; printf "a\nb" | { while read -r l || [ -n "$l" ]; do echo "[$l]"; done; }` },
  { line: `grep -r apple a.txt dir; sed -n '$=' a.txt; head -n1 a.txt | cut -c1-3; basename -a /x/y.md z/w.txt`, files: MIXED },
  { line: `mkdir -p "a b/c d" && touch "a b/c d/e f.txt" && find . -name "*f.txt"; ls "a b"` },
  { line: `[[ x == "x*" ]] || echo literal; p="x*"; [[ xy == $p ]] && echo glob; [[ -z $unset ]] && echo z; echo "\${unset:-$(echo d)}"` },
  { line: `for f in *.md; do echo "\${f%.*}"; done; echo $(( $(wc -l < a.txt) + 1 )); wc -l < a.txt; grep -c a < a.txt`, files: { ...WEEKLY, ...MIXED } },
  { line: `cat <<EOF | sort
c $(echo b)
a
EOF
cat <<EOF > out.txt
x
EOF
cat out.txt` },
  { line: `test -f a.txt && echo yes || echo no; test -f zz && echo yes || echo no; for i in {1..3}; do echo $i; done; for f in "$@"; do echo none; done; set -- a b; echo $# "$@" "$*"`, files: MIXED },
  { line: `printf '%s\n' *.md | wc -l; ls -1 | wc -l; find . -maxdepth 1 -type d | wc -l`, files: WEEKLY },
  { line: `echo x | tee nod/f; echo $?; echo y > nod/f; echo $?` },
  { line: `cp -v a.txt c.txt; mv -v c.txt d.txt; ls`, files: MIXED },
  { line: `echo "a b" > "x y"; cat "x y" | wc -w; rm "x y"; ls | wc -l` },
  { line: `n=$(ls | wc -l); echo "count: $n"; if [ "$n" -gt 3 ]; then echo many; fi`, files: MIXED },
  { line: `echo "$((5 / 0))"; echo after` },
  { line: `grep -n "" nums.txt | tail -2; grep -m1 -n 1 nums.txt; grep -A0 9 nums.txt; grep -E "^-?[0-9]+$" nums.txt`, files: MIXED },
  { line: `ls -a empty; ls -A empty; ls empty | wc -l; rmdir empty && ls`, files: MIXED },
  { line: `echo -e "x\ty" | cut -f2; echo "a	b" | cut -f1; printf "1,2\n3,4\n" | cut -d, -f2 | paste -sd+`, files: MIXED },
  { line: `x=5; y=x; echo $((y + 1)); z="3 + 4"; echo $((z)); echo $(( 1 < 2 && 3 > 4 ))` },
  { line: `a="hello world"; echo \${a/o/0} \${a//o/0} \${a/#h/H} \${a/%d/D} \${a/xyz/Q} "\${a// /}"` },
  { line: `ls -R | head -5; ls dir/sub dir`, files: MIXED },
  { line: `mv "my file.txt" my_file.txt && ls my*; cp my_file.txt "copy of.txt"; ls *of*`, files: MIXED },
  // ---- Syntax ----
  { line: 'echo "unclosed' },
  { line: 'if true; then echo x' },
  { line: 'echo a; ; echo b' },
  { line: 'echo a | ' },
  { line: 'echo a # comment\necho b # another' },
  { line: 'echo a \\\n  b; echo c;echo d' }
];
