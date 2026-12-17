export interface LWWElement<T> {
  element: T;
  timestamp: number;
  nodeId: string;
}

export interface PNCounterState {
  sku: string;
  increments: Record<string, number>;
  decrements: Record<string, number>;
}

export class CRDTStockResolver {
  public static mergeLWW<T>(current: LWWElement<T>, incoming: LWWElement<T>): LWWElement<T> {
    if (incoming.timestamp > current.timestamp) {
      return incoming;
    }
    if (incoming.timestamp === current.timestamp && incoming.nodeId > current.nodeId) {
      return incoming;
    }
    return current;
  }

  public static createStockCounter(sku: string): PNCounterState {
    return { sku, increments: {}, decrements: {} };
  }

  public static increment(state: PNCounterState, nodeId: string, amount: number): PNCounterState {
    return {
      ...state,
      increments: { ...state.increments, [nodeId]: (state.increments[nodeId] || 0) + amount },
    };
  }

  public static decrement(state: PNCounterState, nodeId: string, amount: number): PNCounterState {
    return {
      ...state,
      decrements: { ...state.decrements, [nodeId]: (state.decrements[nodeId] || 0) + amount },
    };
  }

  public static getValue(state: PNCounterState): number {
    const inc = Object.values(state.increments).reduce((a, b) => a + b, 0);
    const dec = Object.values(state.decrements).reduce((a, b) => a + b, 0);
    return Math.max(0, inc - dec);
  }

  public static merge(stateA: PNCounterState, stateB: PNCounterState): PNCounterState {
    const mergedIncrements: Record<string, number> = { ...stateA.increments };
    for (const [nodeId, val] of Object.entries(stateB.increments)) {
      mergedIncrements[nodeId] = Math.max(mergedIncrements[nodeId] || 0, val);
    }
    const mergedDecrements: Record<string, number> = { ...stateA.decrements };
    for (const [nodeId, val] of Object.entries(stateB.decrements)) {
      mergedDecrements[nodeId] = Math.max(mergedDecrements[nodeId] || 0, val);
    }
    return {
      sku: stateA.sku,
      increments: mergedIncrements,
      decrements: mergedDecrements,
    };
  }
}
