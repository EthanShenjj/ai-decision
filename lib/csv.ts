import type { Row } from './domain'
export function parseCSV(input: string): Row[] {
  const lines = input
    .trim()
    .split(/\r?\n/)
    .map((line, i) => {
      const cells: string[] = line.match(/("(?:[^"]|"")*"|[^,"]*)(,|$)/g) ?? []
      if (cells.join('') !== line) throw Error('第 ' + (i + 1) + ' 行引号错误')
      cells.pop()
      if (line.endsWith(',')) cells.push('')
      return cells.map((c) => c.replace(/,$/, '').trim().replace(/^"|"$/g, '').replaceAll('""', '"'))
    })
  const [keys, ...rows] = lines
  if (!keys.length || keys.some((k) => !k) || new Set(keys).size !== keys.length)
    throw Error('表头缺失或重复')
  return rows.map((r, i) => {
    if (r.length !== keys.length) throw Error('第 ' + (i + 2) + ' 行列数不匹配')
    return Object.fromEntries(r.map((v, j) => [keys[j], v]))
  })
}
