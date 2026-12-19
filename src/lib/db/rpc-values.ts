/** Encode JSON arguments before passing them to node-postgres. */
export function encodeApplicationRpcValue(name: string, key: string, value: unknown): unknown {
  const jsonArgument =
    (name === 'replace_flow_graph' && (key === 'p_nodes' || key === 'p_flow')) ||
    (name === 'create_broadcast_with_recipients' && key === 'p_template_params')
  if (jsonArgument && value !== null && value !== undefined) return JSON.stringify(value)
  if (key.includes('embedding') && Array.isArray(value)) return JSON.stringify(value)
  return value
}
