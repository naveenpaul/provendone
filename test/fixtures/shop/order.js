// Amounts are whole rupees. An order can have many payments.
export function createOrder(total) {
  return { total, status: 'confirmed', payments: [] };
}

export function recordPayment(order, amount) {
  return { ...order, payments: [...order.payments, amount] };
}

export function cancelOrder(order) {
  return { ...order, status: 'cancelled' };
}
