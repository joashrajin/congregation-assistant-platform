import { Link } from "spacepress/app";

export const metadata = {
  title: "Page not found",
};

export default function NotFound() {
  return (
    <section>
      <h1>Page not found</h1>
      <p className="lead">That address does not match a page on Congregation Assistant Platform.</p>
      <div className="actions">
        <Link className="button" href="/">
          Go to overview
        </Link>
        <Link className="button button-secondary" href="/apply">
          Apply for a workspace
        </Link>
      </div>
    </section>
  );
}
