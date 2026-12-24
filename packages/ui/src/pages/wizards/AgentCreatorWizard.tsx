/** Compatibility entry point for the shared chat profile form. */
import { Navigate } from 'react-router';

interface Props {
  onComplete: () => void;
  onCancel: () => void;
}

export function AgentCreatorWizard(_props: Props) {
  return <Navigate to="/agents/profiles?create=1" replace />;
}
