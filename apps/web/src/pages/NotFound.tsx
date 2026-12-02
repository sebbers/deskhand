import { Link } from "react-router";

export function NotFound() {
  return (
    <section className="page">
      <h1>Not found</h1>
      <p>
        There's nothing at this address. <Link to="/orders">Back to orders</Link>
      </p>
    </section>
  );
}
