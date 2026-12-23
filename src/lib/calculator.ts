// Safe math expression evaluator (shunting-yard algorithm, no eval / Function)

type Token =
  | { type: 'num'; value: number }
  | { type: 'op'; value: string }
  | { type: 'fn'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' };

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sqrt', 'log', 'ln', 'abs']);
const PRECEDENCE: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3 };
const RIGHT_ASSOC = new Set(['^']);

function tokenize(expr: string): Token[] {
  const clean = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').toLowerCase();
  const tokens: Token[] = [];
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      while (i < clean.length && /[0-9.]/.test(clean[i])) {
        numStr += clean[i++];
      }
      const value = Number(numStr);
      if (Number.isNaN(value)) throw new Error('Invalid number');
      tokens.push({ type: 'num', value });
      continue;
    }
    if (/[a-z]/.test(ch)) {
      let id = '';
      while (i < clean.length && /[a-z]/.test(clean[i])) {
        id += clean[i++];
      }
      if (id in CONSTANTS) {
        tokens.push({ type: 'num', value: CONSTANTS[id] });
      } else if (FUNCTIONS.has(id)) {
        tokens.push({ type: 'fn', value: id });
      } else {
        throw new Error(`Unknown identifier: ${id}`);
      }
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch in PRECEDENCE) {
      // Handle unary minus
      const prev = tokens[tokens.length - 1];
      if (ch === '-' && (!prev || prev.type === 'op' || prev.type === 'lparen')) {
        tokens.push({ type: 'num', value: 0 });
      }
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected symbol: ${ch}`);
  }
  return tokens;
}

export function evaluateExpression(raw: string): string {
  const tokens = tokenize(raw.trim());
  if (tokens.length === 0) throw new Error('Empty expression');

  const output: Token[] = [];
  const ops: Token[] = [];

  for (const tok of tokens) {
    if (tok.type === 'num') {
      output.push(tok);
    } else if (tok.type === 'fn' || tok.type === 'lparen') {
      ops.push(tok);
    } else if (tok.type === 'op') {
      while (ops.length > 0) {
        const top = ops[ops.length - 1];
        if (
          top.type === 'op' &&
          (PRECEDENCE[top.value] > PRECEDENCE[tok.value] ||
            (PRECEDENCE[top.value] === PRECEDENCE[tok.value] && !RIGHT_ASSOC.has(tok.value)))
        ) {
          output.push(ops.pop()!);
        } else {
          break;
        }
      }
      ops.push(tok);
    } else if (tok.type === 'rparen') {
      while (ops.length > 0 && ops[ops.length - 1].type !== 'lparen') {
        output.push(ops.pop()!);
      }
      if (ops.length === 0) throw new Error('Mismatched parentheses');
      ops.pop();
      if (ops.length > 0 && ops[ops.length - 1].type === 'fn') {
        output.push(ops.pop()!);
      }
    }
  }

  while (ops.length > 0) {
    const top = ops.pop()!;
    if (top.type === 'lparen') throw new Error('Mismatched parentheses');
    output.push(top);
  }

  const stack: number[] = [];
  for (const tok of output) {
    if (tok.type === 'num') {
      stack.push(tok.value);
    } else if (tok.type === 'op') {
      if (stack.length < 2) throw new Error('Invalid syntax');
      const b = stack.pop()!;
      const a = stack.pop()!;
      switch (tok.value) {
        case '+': stack.push(a + b); break;
        case '-': stack.push(a - b); break;
        case '*': stack.push(a * b); break;
        case '/':
          if (b === 0) throw new Error('Cannot divide by zero');
          stack.push(a / b);
          break;
        case '%': stack.push(a % b); break;
        case '^': stack.push(Math.pow(a, b)); break;
      }
    } else if (tok.type === 'fn') {
      if (stack.length < 1) throw new Error('Invalid function call');
      const v = stack.pop()!;
      switch (tok.value) {
        case 'sin': stack.push(Math.sin((v * Math.PI) / 180)); break;
        case 'cos': stack.push(Math.cos((v * Math.PI) / 180)); break;
        case 'tan': stack.push(Math.tan((v * Math.PI) / 180)); break;
        case 'asin': stack.push((Math.asin(v) * 180) / Math.PI); break;
        case 'acos': stack.push((Math.acos(v) * 180) / Math.PI); break;
        case 'atan': stack.push((Math.atan(v) * 180) / Math.PI); break;
        case 'sqrt':
          if (v < 0) throw new Error('Invalid sqrt input');
          stack.push(Math.sqrt(v));
          break;
        case 'log': stack.push(Math.log10(v)); break;
        case 'ln': stack.push(Math.log(v)); break;
        case 'abs': stack.push(Math.abs(v)); break;
      }
    }
  }

  if (stack.length !== 1 || !Number.isFinite(stack[0])) {
    throw new Error('Result is undefined');
  }
  const rounded = Math.round(stack[0] * 1e10) / 1e10;
  return String(rounded);
}
