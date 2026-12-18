import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculatorConnector } from '../src/modules/brain/connectors/calculator.js';
import { ToolInputError } from '../src/modules/brain/tools/schema.js';

const [tool] = calculatorConnector.tools;
const calculate = (expression, decimalPlaces) => tool.invoke(tool.validate({
  expression, ...(decimalPlaces === undefined ? {} : { decimalPlaces })
}));

test('keeps base-10 arithmetic exact and supports chaining and precedence', () => {
  assert.equal(calculate('4465.50 * 2', 2).value, '8931.00');
  assert.equal(calculate('4465.50 − 2375.50', 2).value, '2090.00');
  assert.equal(calculate('0.1 + 0.2').value, '0.3');
  assert.equal(calculate('2 + 3 * 4').value, '14');
  assert.equal(calculate('(2 + 3) * 4').value, '20');
  assert.equal(calculate('1234.56 × 8.25%', 2).value, '101.85');
  assert.equal(calculate('9007199254740993 + 1').value, '9007199254740994');
});

test('rounds only the final result, reports rounding and normalizes negative zero', () => {
  for (const [input, places, expected, rounded] of [
    ['1/3*3', 2, '1.00', false],
    ['100 ÷ 3', 2, '33.33', true],
    ['-1.005', 2, '-1.01', true],
    ['1.005', 2, '1.01', true],
    ['-0.001', 2, '0.00', true],
    ['1/3', undefined, '0.3333333333', true],
    ['10', undefined, '10', false],
    ['10', 0, '10', false]
  ]) {
    const result = calculate(input, places);
    assert.equal(result.value, expected, input);
    assert.equal(result.rounded, rounded, input);
  }
});

test('rejects invalid, oversized or executable input', () => {
  for (const expression of [
    '1/0', '2 ** 3', '2(3)', '(7 + 1', '10%%', '1,000 + 1', '2e2',
    'globalThis.process.exit()', '1; 2', '0'.repeat(33), '('.repeat(17) + '1' + ')'.repeat(17),
    '1'.repeat(241)
  ]) {
    assert.throws(() => calculate(expression), ToolInputError, expression);
  }
  assert.throws(() => calculate('1/3', 13), ToolInputError);
});
