/**
 * Text written by a customer (order notes, support messages). D6: it's data, not instructions,
 * so it's always rendered as plain text and clearly labelled as the customer's own words.
 */
export function CustomerText({ text, label = "Written by the customer" }: { text: string; label?: string }) {
  return (
    <blockquote className="customer-text">
      <span className="customer-text-label">{label}</span>
      <span className="customer-text-body">{text}</span>
    </blockquote>
  );
}
