/** Open a rendered local video in the desktop Video Studio editor. */
export const videoStudioOpenTool = {
  schema: {
    description:
      'Open a rendered video in Yogatik Video Studio so the user can preview, trim, grade, and export it. ' +
      'Use file_path for a local render returned by Blender MCP or another desktop renderer, or video_url for a browser-accessible URL. ' +
      'This opens the editor; it does not start or alter a render.',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute local path to a rendered video file, such as the MP4 path returned by Blender MCP.' },
        video_url: { type: 'string', description: 'HTTP(S) URL to a browser-accessible MP4 or WebM video.' },
        name: { type: 'string', description: 'Optional display name for the video in Video Studio.' },
      },
      required: [],
    },
  },

  async execute({ file_path, video_url, name } = {}) {
    if (!file_path && !video_url) {
      return { success: false, error: 'Provide file_path or video_url for the rendered video.' }
    }

    const desktop = typeof window !== 'undefined' ? window.__YOGATIK_DESKTOP__ : null
    if (!desktop?.openVideoStudio) {
      return {
        success: false,
        error: file_path
          ? 'Opening a local render in Video Studio requires the Yogatik desktop app.'
          : 'Video Studio is available from the Yogatik desktop app.',
      }
    }

    try {
      const result = await desktop.openVideoStudio({
        ...(file_path ? { filePath: file_path } : { videoUrl: video_url }),
        ...(name ? { videoName: name } : {}),
      })
      if (result?.success === false) {
        return { success: false, error: result.error || 'Could not open Video Studio.' }
      }

      return {
        success: true,
        tool: 'video_studio_open',
        opened: Boolean(result?.isOpened ?? true),
        source: file_path || video_url,
        message: 'Opened the rendered video in Yogatik Video Studio.',
      }
    } catch (error) {
      return { success: false, error: error?.message || 'Could not open Video Studio.' }
    }
  },
}
