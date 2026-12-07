import { Link } from "react-router";
import { useDocumentTitle } from "../components/Page";

export function NotFound() {
  // Without this the tab keeps the title of the page that was open before.
  useDocumentTitle("Not found");
  return (
    <section className="page">
      <h1>Not found</h1>
      <p>
        There's nothing at this address. <Link to="/orders">Back to orders</Link>
      </p>
    </section>
  );
}
