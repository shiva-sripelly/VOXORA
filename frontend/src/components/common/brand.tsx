import { Link } from "react-router";

export function Brand() {
  return (
    <Link to="/" className="wordmark" aria-label="Voxora home">
      <img src="/mark.svg" alt="" width={34} height={34} />
      <span>VOXORA</span>
    </Link>
  );
}
