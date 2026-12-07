import React, { useEffect } from "react";
import { IoTrashOutline, IoClose } from "react-icons/io5";

/**
 * Clean accessible confirmation modal supporting "Delete for me" and "Delete for everyone".
 */
const DeleteMessageModal = ({
  isOpen,
  count = 1,
  canDeleteForEveryone = false,
  isDeleting = false,
  onDeleteForMe,
  onDeleteForEveryone,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !isDeleting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isDeleting, onClose]);

  if (!isOpen) return null;

  const label = count > 1 ? `Delete ${count} messages?` : "Delete message?";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4 animate-fade-in"
      onClick={() => !isDeleting && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Delete Message Confirmation"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
      >
        <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
              <IoTrashOutline size={20} />
            </div>
            <div>
              <h3 className="text-[15px] font-bold text-slate-900">{label}</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {canDeleteForEveryone
                  ? "Choose whether to remove this for everyone or only from your view."
                  : "This will remove the selected message from your chat history."}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isDeleting}
            onClick={onClose}
            aria-label="Close delete confirmation"
            className="w-7 h-7 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center cursor-pointer disabled:opacity-40"
          >
            <IoClose size={18} />
          </button>
        </div>

        <div className="px-5 pb-5 pt-2 flex flex-col gap-2">
          {canDeleteForEveryone && (
            <button
              type="button"
              disabled={isDeleting}
              onClick={onDeleteForEveryone}
              className="w-full py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-semibold text-sm transition cursor-pointer disabled:opacity-50"
            >
              {isDeleting ? "Deleting..." : "Delete for everyone"}
            </button>
          )}
          <button
            type="button"
            disabled={isDeleting}
            onClick={onDeleteForMe}
            className="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 active:scale-[0.99] text-slate-800 font-semibold text-sm transition cursor-pointer disabled:opacity-50"
          >
            {isDeleting ? "Deleting..." : "Delete for me"}
          </button>
          <button
            type="button"
            disabled={isDeleting}
            onClick={onClose}
            className="w-full py-2 px-4 rounded-xl bg-white hover:bg-slate-50 text-slate-500 font-medium text-sm transition cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};

export default DeleteMessageModal;
