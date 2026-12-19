import { describe, expect, it } from 'vitest'
import { encodeApplicationRpcValue } from './rpc-values'

describe('application RPC values', () => {
  it('encodes flow nodes and flow metadata as JSON', () => {
    expect(encodeApplicationRpcValue('replace_flow_graph', 'p_nodes', [{ node_key: 'start' }]))
      .toBe('[{"node_key":"start"}]')
    expect(encodeApplicationRpcValue('replace_flow_graph', 'p_flow', { name: 'Flow' }))
      .toBe('{"name":"Flow"}')
    expect(encodeApplicationRpcValue('replace_flow_graph', 'p_nodes', [] )).toBe('[]')
  })
  it('preserves PostgreSQL arrays and encodes broadcast JSON', () => {
    expect(encodeApplicationRpcValue('create_broadcast_with_recipients', 'p_contact_ids', ['id'])).toEqual(['id'])
    expect(encodeApplicationRpcValue('create_broadcast_with_recipients', 'p_template_params', [[]])).toBe('[[]]')
  })
})
