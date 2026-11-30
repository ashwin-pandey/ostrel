package mextensionserver.controller

/** The most an `rpc.result` frame may carry: the host drops the connection at 1 MiB, so a margin is kept for the envelope. */
internal object BridgeResultLimit {
    const val MAX_RESULT_FRAME_BYTES = (1 shl 20) - 8 * 1024
}
