/**
 * Safe inline math expression evaluator.
 * Evaluates expressions like "800+700", "1500 + 250*2", "2000 - 350", "4 * 500"
 * without invoking unsafe eval() or Function().
 */

export function evaluateExpression(input: string): { value: number | null; error: string | null } {
  if (!input || !input.trim()) {
    return { value: null, error: 'Empty expression' };
  }

  // Clean string: replace commas, normalize multiply symbols 'x', 'X' to '*'
  const sanitized = input
    .replace(/,/g, '')
    .replace(/[xX×]/g, '*')
    .replace(/÷/g, '/')
    .trim();

  // Allow only digits, +, -, *, /, ., (, ), and whitespace
  if (!/^[0-9+\-*/.()\s]+$/.test(sanitized)) {
    return { value: null, error: 'Invalid characters in math expression' };
  }

  try {
    const tokens = tokenize(sanitized);
    if (tokens.length === 0) return { value: null, error: 'Empty expression' };

    let position = 0;

    function peek(): string | null {
      return position < tokens.length ? tokens[position] : null;
    }

    function consume(): string {
      return tokens[position++];
    }

    // Grammar:
    // Expression = Term (( '+' | '-' ) Term)*
    // Term = Factor (( '*' | '/' ) Factor)*
    // Factor = Number | '(' Expression ')' | ('-' Factor)

    function parseExpression(): number {
      let result = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = consume();
        const next = parseTerm();
        if (op === '+') result += next;
        else result -= next;
      }
      return result;
    }

    function parseTerm(): number {
      let result = parseFactor();
      while (peek() === '*' || peek() === '/') {
        const op = consume();
        const next = parseFactor();
        if (op === '*') {
          result *= next;
        } else {
          if (next === 0) throw new Error('Division by zero');
          result /= next;
        }
      }
      return result;
    }

    function parseFactor(): number {
      const token = peek();
      if (!token) throw new Error('Unexpected end of input');

      if (token === '+') {
        consume();
        return parseFactor();
      }

      if (token === '-') {
        consume();
        return -parseFactor();
      }

      if (token === '(') {
        consume();
        const expr = parseExpression();
        if (consume() !== ')') throw new Error("Missing closing ')'");
        return expr;
      }

      const num = parseFloat(token);
      if (isNaN(num)) {
        throw new Error(`Invalid number: ${token}`);
      }
      consume();
      return num;
    }

    const value = parseExpression();

    if (position < tokens.length) {
      throw new Error(`Unexpected token '${tokens[position]}'`);
    }

    if (!isFinite(value) || isNaN(value)) {
      return { value: null, error: 'Result is not a finite number' };
    }

    // Round to 2 decimal places to avoid floating point imprecision
    const rounded = Math.round(value * 100) / 100;
    return { value: rounded, error: null };
  } catch (err) {
    return { value: null, error: (err as Error).message || 'Calculation error' };
  }
}

function tokenize(str: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < str.length) {
    const char = str[i];
    if (/\s/.test(char)) {
      i++;
      continue;
    }

    if (['+', '-', '*', '/', '(', ')'].includes(char)) {
      tokens.push(char);
      i++;
      continue;
    }

    if (/[0-9.]/.test(char)) {
      let numStr = '';
      while (i < str.length && /[0-9.]/.test(str[i])) {
        numStr += str[i];
        i++;
      }
      tokens.push(numStr);
      continue;
    }

    i++;
  }
  return tokens;
}

export function formatNaira(amount: number): string {
  return new Intl.NumberFormat('en-NG', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}
