import { useCallback, useState, useSyncExternalStore } from 'react';
import { pwaInstallController } from '../protocol/pwaInstall';

export function usePwaInstall() {
  const controller = pwaInstallController;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getServerSnapshot);
  const [showInstructions, setShowInstructions] = useState(false);
  const closeInstructions = useCallback(() => setShowInstructions(false), []);

  const requestInstall = () => {
    if (state.isInstalled || state.isPrompting) return;
    if (!state.canPrompt) {
      setShowInstructions(true);
      return;
    }
    void controller.prompt().then((handled) => {
      if (!handled) setShowInstructions(true);
    });
  };

  return {
    ...state,
    showInstructions: showInstructions && !state.isInstalled,
    requestInstall,
    closeInstructions,
    dismiss: () => {
      controller.dismiss();
      closeInstructions();
    },
  };
}
