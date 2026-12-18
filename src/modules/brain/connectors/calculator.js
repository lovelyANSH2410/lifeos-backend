import { ToolInputError, validateArguments } from '../tools/schema.js';

const parameters = {
  type: 'object',
  properties: {
    expression: {
      type: 'string', minLength: 1, maxLength: 240,
      description: 'Arithmetic with plain decimals, +, -, *, /, parentheses and postfix %. Example: 1234.56 * 8.25%. No currency symbols or thousands separators.'
    },
    decimalPlaces: {
      type: 'integer', minimum: 0, maximum: 12,
      description: 'Digits after the decimal point. Use 2 for typical currency amounts unless the user requests a different precision. Omit for up to 10 digits.'
    }
  },
  required: ['expression']
};

function gcd(a, b) {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a;
}

function fraction(n, d = 1n) {
  if (d === 0n) throw new ToolInputError('Division by zero is undefined.');
  if (d < 0n) { n = -n; d = -d; }
  const divisor = gcd(n, d);
  return { n: n / divisor, d: d / divisor };
}

function decimal(token) {
  const [whole, digits = ''] = token.split('.');
  if (whole.length + digits.length > 32) throw new ToolInputError('Each number can contain at most 32 digits.');
  return fraction(BigInt((whole || '0') + digits), 10n ** BigInt(digits.length));
}

function tokenize(source) {
  const expression = source.trim().replaceAll('×', '*').replaceAll('÷', '/').replaceAll('−', '-');
  const pattern = /\s*(\d+(?:\.\d+)?|\.\d+|[+\-*/()%])/y;
  const tokens = [];
  while (pattern.lastIndex < expression.length) {
    const match = pattern.exec(expression);
    if (!match) throw new ToolInputError('Use only decimals, arithmetic operators, parentheses and percentages.');
    tokens.push(match[1]);
  }
  return tokens;
}

function parse(tokens) {
  let cursor = 0;

  function atom(depth) {
    let negative = false;
    while (tokens[cursor] === '-' || tokens[cursor] === '+') {
      if (tokens[cursor++] === '-') negative = !negative;
    }

    const token = tokens[cursor++];
    let value;
    if (token === '(') {
      if (depth >= 16) throw new ToolInputError('The expression has too many nested parentheses.');
      value = sum(depth + 1);
      if (tokens[cursor++] !== ')') throw new ToolInputError('A closing parenthesis is missing.');
    } else if (/^(?:\d|\.\d)/.test(token ?? '')) {
      value = decimal(token);
    } else {
      throw new ToolInputError('Expected a number or a parenthesized expression.');
    }

    if (tokens[cursor] === '%') {
      cursor++;
      value = fraction(value.n, value.d * 100n);
    }
    return negative ? { n: -value.n, d: value.d } : value;
  }

  function product(depth) {
    let left = atom(depth);
    while (tokens[cursor] === '*' || tokens[cursor] === '/') {
      const operator = tokens[cursor++];
      const right = atom(depth);
      left = operator === '*'
        ? fraction(left.n * right.n, left.d * right.d)
        : fraction(left.n * right.d, left.d * right.n);
    }
    return left;
  }

  function sum(depth) {
    let left = product(depth);
    while (tokens[cursor] === '+' || tokens[cursor] === '-') {
      const operator = tokens[cursor++];
      const right = product(depth);
      const sign = operator === '+' ? 1n : -1n;
      left = fraction(left.n * right.d + sign * right.n * left.d, left.d * right.d);
    }
    return left;
  }

  const result = sum(0);
  if (cursor !== tokens.length) throw new ToolInputError('Use an explicit operator between terms.');
  return result;
}

function formatDecimal({ n, d }, decimalPlaces) {
  const places = decimalPlaces ?? 10;
  const scaled = (n < 0n ? -n : n) * 10n ** BigInt(places);
  const remainder = scaled % d;
  const units = scaled / d + (remainder * 2n >= d ? 1n : 0n);
  const digits = String(units).padStart(places + 1, '0');
  const sign = n < 0n && units > 0n ? '-' : '';
  let value = sign + (places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`);
  if (decimalPlaces == null) value = value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return { value, rounded: remainder !== 0n };
}

function calculate({ expression, decimalPlaces }) {
  const { value, rounded } = formatDecimal(parse(tokenize(expression)), decimalPlaces);
  return {
    expression, value, rounded,
    summary: rounded ? `${expression} rounds to ${value}.` : `${expression} = ${value}.`
  };
}

export const calculatorConnector = {
  id: 'calculator',
  tools: [{
    name: 'math.calculate',
    description: 'Perform exact arithmetic for amounts, totals, differences, percentages, multiplication, and splits. Use the returned value instead of calculating in prose. Percentage literals such as 15% evaluate to 0.15. Rounds ties away from zero when needed.',
    parameters,
    category: 'read',
    validate: args => validateArguments(parameters, args),
    invoke: calculate
  }]
};
