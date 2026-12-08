import { useEffect } from "react";
import { useNavigate } from "react-router";
import { POCKET_PLAYGROUND_PATH } from "dormouse-lib/site/site-paths";

export default function Pocket() {
  const navigate = useNavigate();

  useEffect(() => {
    navigate(
      {
        pathname: POCKET_PLAYGROUND_PATH,
        search: window.location.search,
        hash: window.location.hash,
      },
      { replace: true },
    );
  }, [navigate]);

  return (
    <main className="fixed inset-0 bg-[var(--color-bg)] text-[var(--color-text)]" />
  );
}
