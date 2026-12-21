// A typical small TypeScript service, used as the "source code" sample.

export interface Order {
  id: string;
  customerId: string;
  items: { sku: string; quantity: number; unitPrice: number }[];
  createdAt: Date;
}

export class OrderService {
  constructor(private readonly repository: Map<string, Order>) {}

  async findById(orderId: string): Promise<Order | undefined> {
    return this.repository.get(orderId);
  }

  calculateTotal(order: Order): number {
    return order.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  }

  async create(order: Order): Promise<Order> {
    if (this.repository.has(order.id)) {
      throw new Error(`Order ${order.id} already exists`);
    }
    this.repository.set(order.id, order);
    return order;
  }
}
