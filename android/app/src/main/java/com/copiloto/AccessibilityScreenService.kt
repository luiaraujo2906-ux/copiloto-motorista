package com.copiloto

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.concurrent.Executor

class AccessibilityScreenService : AccessibilityService() {
  private val handler = Handler(Looper.getMainLooper())
  private val mainExecutor: Executor = Executor { command -> handler.post(command) }
  private val windowManager by lazy { getSystemService(WindowManager::class.java) }
  private val maxNodes = 500
  private var analysisSequence = 0L
  private var pendingAnalysis: Runnable? = null
  private var recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
  private var lastFingerprint: String? = null
  private var fareSignalView: FrameLayout? = null

  override fun onServiceConnected() {
    super.onServiceConnected()
    currentService = this
    serviceInfo = serviceInfo.apply {
      flags = flags or
        android.accessibilityservice.AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
        android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
    }
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null || !isRelevantEvent(event.eventType)) return

    if (!ScreenMonitorSettings.isMonitoring(this)) {
      hideFareSignal()
      lastFingerprint = null
      return
    }
    val eventPackage = event.packageName?.toString()
    if (eventPackage == null || !TargetAppPackages.contains(eventPackage)) {
      if (eventPackage == packageName) {
        val foregroundPackage = rootInActiveWindow?.packageName?.toString()
        if (foregroundPackage == null || !TargetAppPackages.contains(foregroundPackage)) {
          hideFareSignal()
          lastFingerprint = null
        }
        return
      }

      val foregroundPackage = rootInActiveWindow?.packageName?.toString()
      if (foregroundPackage != null && TargetAppPackages.contains(foregroundPackage)) {
        return
      }

      analysisSequence += 1
      pendingAnalysis?.let(handler::removeCallbacks)
      pendingAnalysis = null
      hideFareSignal()
      lastFingerprint = null
      return
    }

    analysisSequence += 1
    val sequence = analysisSequence
    pendingAnalysis?.let(handler::removeCallbacks)
    pendingAnalysis = null

    val epoch = ScreenMonitorSettings.epoch(this)
    pendingAnalysis = Runnable { analyze(sequence, epoch, eventPackage) }
    handler.postDelayed(pendingAnalysis!!, SCREEN_SETTLE_DELAY_MILLIS)
  }

  fun showFareSignal(
    fare: String,
    distance: String,
    time: String,
    rate: String,
    suggestedFare: String,
    fuelCost: String,
    oilCost: String,
    totalVehicleCost: String,
    netFare: String,
    vehicleCostsConfigured: Boolean,
    classification: String,
    backgroundColor: String,
    onComplete: (Exception?) -> Unit,
  ) {
    handler.post {
      try {
        val foregroundPackage = rootInActiveWindow?.packageName?.toString()
        if (
          !ScreenMonitorSettings.isMonitoring(this) ||
          foregroundPackage == null ||
          !TargetAppPackages.contains(foregroundPackage)
        ) {
          removeFareSignalView()
          onComplete(null)
          return@post
        }
        removeFareSignalView()

        val card = LinearLayout(this).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(dp(12), dp(7), dp(12), dp(7))
          background = GradientDrawable().apply {
            setColor(Color.WHITE)
            cornerRadius = dp(18).toFloat()
            setStroke(dp(1), Color.parseColor("#E5EBE7"))
          }
          elevation = dp(10).toFloat()
          isClickable = true
          contentDescription = "Fechar farol de valores"
          setOnClickListener { removeFareSignalView() }
        }
        val signalColor = Color.parseColor(backgroundColor)
        val signalTextColor = if (classification == "média") {
          Color.parseColor("#875B00")
        } else {
          signalColor
        }
        val badgeColor = when (classification) {
          "ruim" -> Color.parseColor("#FCE9E8")
          "média" -> Color.parseColor("#FFF3D6")
          else -> Color.parseColor("#E5F4EB")
        }

        card.addView(
          trafficLight(classification, signalColor),
          LinearLayout.LayoutParams(
            dp(36),
            LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply {
            marginEnd = dp(12)
          },
        )
        val offerDetails = LinearLayout(this).apply {
          orientation = LinearLayout.VERTICAL
        }
        card.addView(
          offerDetails,
          LinearLayout.LayoutParams(
            0,
            LinearLayout.LayoutParams.WRAP_CONTENT,
            1f,
          ),
        )

        val heading = LinearLayout(this).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
        }
        heading.addView(
          signalText("FAROL DE VALORES", 10f, true, Color.parseColor("#65716B")).apply {
            letterSpacing = 0.08f
          },
          LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
        )
        heading.addView(
          signalText(classification.uppercase(), 9f, true, signalTextColor).apply {
            letterSpacing = 0.06f
            setPadding(dp(8), dp(3), dp(8), dp(3))
            background = GradientDrawable().apply {
              setColor(badgeColor)
              cornerRadius = dp(10).toFloat()
            }
          },
        )
        offerDetails.addView(heading)

        val distanceRow = LinearLayout(this).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(0, dp(3), 0, 0)
        }
        distanceRow.addView(
          signalIcon(R.drawable.ic_fare_distance, signalColor),
          LinearLayout.LayoutParams(dp(18), dp(18)).apply {
            marginEnd = dp(5)
          },
        )
        distanceRow.addView(
          signalText("DISTÂNCIA", 8f, true, Color.parseColor("#758079")),
        )
        distanceRow.addView(
          signalText(distance, 22f, true, Color.parseColor("#17231D")).apply {
            includeFontPadding = false
            setPadding(dp(5), 0, 0, 0)
          },
          LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
        )
        offerDetails.addView(distanceRow)

        val metrics = LinearLayout(this).apply {
          orientation = LinearLayout.HORIZONTAL
          setPadding(0, dp(5), 0, 0)
        }
        listOf(
          Triple(R.drawable.ic_fare_money, "VALOR", fare),
          Triple(R.drawable.ic_fare_time, "TEMPO", time),
          Triple(
            R.drawable.ic_fare_money,
            if (vehicleCostsConfigured) "LÍQ./KM" else "POR KM",
            rate,
          ),
        ).forEachIndexed { index, (icon, label, value) ->
          metrics.addView(
            signalMetric(icon, label, value),
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
              if (index < 2) marginEnd = dp(4)
            },
          )
        }
        offerDetails.addView(metrics)

        val vehicleCosts = LinearLayout(this).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(dp(6), dp(5), dp(6), dp(5))
          background = GradientDrawable().apply {
            setColor(Color.parseColor("#F3F6F4"))
            cornerRadius = dp(8).toFloat()
          }
        }
        if (vehicleCostsConfigured) {
          listOf(
            Triple<Int?, String, String>(R.drawable.ic_fare_fuel, "GASOLINA", fuelCost),
            Triple(R.drawable.ic_fare_oil, "ÓLEO", oilCost),
            Triple(null, "CUSTOS", totalVehicleCost),
            Triple(null, "LÍQUIDO", netFare),
          ).forEachIndexed { index, (icon, label, value) ->
            val costMetric = LinearLayout(this).apply {
              orientation = LinearLayout.VERTICAL
              val labelRow = LinearLayout(this@AccessibilityScreenService).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
              }
              if (icon != null) {
                labelRow.addView(
                  signalIcon(icon, Color.parseColor("#7A857F")),
                  LinearLayout.LayoutParams(dp(12), dp(12)).apply {
                    marginEnd = dp(2)
                  },
                )
              }
              labelRow.addView(
                signalText(
                  label,
                  7f,
                  true,
                  if (label == "LÍQUIDO") Color.parseColor("#146B56")
                  else Color.parseColor("#7A857F"),
                ).apply {
                  maxLines = 1
                },
              )
              addView(labelRow)
              addView(
                signalText(
                  value,
                  9f,
                  true,
                  if (label == "LÍQUIDO") Color.parseColor("#146B56")
                  else Color.parseColor("#26332C"),
                ).apply {
                  includeFontPadding = false
                  maxLines = 1
                },
              )
            }
            vehicleCosts.addView(
              costMetric,
              LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                if (index < 3) marginEnd = dp(2)
              },
            )
          }
        } else {
          vehicleCosts.addView(
            signalText(
              "CUSTOS NÃO CONFIGURADOS · configure no Copiloto",
              8f,
              false,
              Color.parseColor("#65716B"),
            ).apply {
              maxLines = 1
            },
          )
        }
        offerDetails.addView(
          vehicleCosts,
          LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply {
            topMargin = dp(5)
          },
        )

        val suggestion = LinearLayout(this).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(dp(8), dp(4), dp(8), dp(4))
          background = GradientDrawable().apply {
            setColor(Color.parseColor("#EDF6F0"))
            cornerRadius = dp(10).toFloat()
          }
        }
        suggestion.addView(
          signalIcon(R.drawable.ic_fare_spark, Color.parseColor("#146B56")),
          LinearLayout.LayoutParams(dp(14), dp(14)).apply {
            marginEnd = dp(4)
          },
        )
        suggestion.addView(
          signalText("SUGERIDO", 9f, true, Color.parseColor("#52645A")).apply {
            letterSpacing = 0.06f
          },
          LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
        )
        suggestion.addView(
          signalText(suggestedFare, 17f, true, Color.parseColor("#146B56")).apply {
            includeFontPadding = false
          },
        )
        offerDetails.addView(
          suggestion,
          LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply {
            topMargin = dp(5)
          },
        )

        val overlay = FrameLayout(this).apply {
          setPadding(dp(12), dp(5), dp(12), dp(5))
          addView(
            card,
            FrameLayout.LayoutParams(
              FrameLayout.LayoutParams.MATCH_PARENT,
              FrameLayout.LayoutParams.WRAP_CONTENT,
            ),
          )
        }
        val layoutParams = WindowManager.LayoutParams(
          WindowManager.LayoutParams.MATCH_PARENT,
          WindowManager.LayoutParams.WRAP_CONTENT,
          WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
          WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
          android.graphics.PixelFormat.TRANSLUCENT,
        ).apply {
          gravity = Gravity.TOP
          y = dp(24)
        }
        windowManager.addView(overlay, layoutParams)
        fareSignalView = overlay
        onComplete(null)
      } catch (error: Exception) {
        removeFareSignalView()
        onComplete(error)
      }
    }
  }

  fun hideFareSignal() {
    handler.post { removeFareSignalView() }
  }

  private fun trafficLight(classification: String, activeColor: Int) =
    LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(dp(5), dp(5), dp(5), dp(5))
      background = GradientDrawable().apply {
        setColor(Color.parseColor("#202925"))
        cornerRadius = dp(14).toFloat()
      }

      val activeIndex = when (classification) {
        "ruim" -> 0
        "média" -> 1
        else -> 2
      }
      val inactiveColor = Color.parseColor("#424A46")
      repeat(3) { index ->
        val active = index == activeIndex
        addView(
          View(this@AccessibilityScreenService).apply {
            background = GradientDrawable().apply {
              shape = GradientDrawable.OVAL
              setColor(if (active) activeColor else inactiveColor)
              if (active) {
                setStroke(dp(1), Color.argb(100, 255, 255, 255))
              }
            }
            if (active) {
              elevation = dp(4).toFloat()
            }
          },
          LinearLayout.LayoutParams(dp(15), dp(15)).apply {
            topMargin = dp(2)
            bottomMargin = dp(2)
          },
        )
      }
    }

  private fun signalIcon(resourceId: Int, tint: Int) =
    ImageView(this).apply {
      setImageResource(resourceId)
      setColorFilter(tint)
      scaleType = ImageView.ScaleType.FIT_CENTER
    }

  private fun signalMetric(icon: Int, label: String, value: String) =
    LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      val heading = LinearLayout(this@AccessibilityScreenService).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        addView(
          signalIcon(icon, Color.parseColor("#7A857F")),
          LinearLayout.LayoutParams(dp(13), dp(13)).apply {
            marginEnd = dp(3)
          },
        )
        addView(
          signalText(label, 8f, true, Color.parseColor("#7A857F")).apply {
            letterSpacing = 0.02f
          },
        )
      }
      addView(heading)
      addView(
        signalText(value, 11f, true, Color.parseColor("#26332C")).apply {
          includeFontPadding = false
          setPadding(0, dp(3), 0, 0)
          maxLines = 1
        },
      )
    }

  private fun signalText(
    text: String,
    size: Float,
    bold: Boolean = false,
    color: Int = Color.WHITE,
  ) =
    TextView(this).apply {
      this.text = text
      setTextColor(color)
      textSize = size
      if (bold) setTypeface(typeface, Typeface.BOLD)
      setPadding(0, dp(2), 0, dp(2))
    }

  private fun removeFareSignalView() {
    fareSignalView?.let { view ->
      if (view.isAttachedToWindow) {
        windowManager.removeView(view)
      }
    }
    fareSignalView = null
  }

  private fun dp(value: Int): Int =
    (value * resources.displayMetrics.density).toInt()

  override fun onInterrupt() {
    hideFareSignal()
  }

  private fun isRelevantEvent(eventType: Int): Boolean =
    eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
      eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
      eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED ||
      eventType == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED ||
      eventType == AccessibilityEvent.TYPE_VIEW_CLICKED ||
      eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED ||
      eventType == AccessibilityEvent.TYPE_VIEW_SELECTED

  private fun analyze(sequence: Long, epoch: Long, eventPackage: String) {
    if (
      sequence != analysisSequence ||
      epoch != ScreenMonitorSettings.epoch(this) ||
      !ScreenMonitorSettings.isMonitoring(this)
    ) {
      return
    }

    val root = rootInActiveWindow
    val foregroundPackage = root?.packageName?.toString()
    if (
      root == null ||
      foregroundPackage.isNullOrBlank() ||
      foregroundPackage != eventPackage ||
      !TargetAppPackages.contains(foregroundPackage)
    ) {
      return
    }

    val accessibilityElements = collectAccessibilityElements(root)
    val displayMetrics = DisplayMetrics()
    getSystemService(DisplayManager::class.java)
      .getDisplay(Display.DEFAULT_DISPLAY)
      ?.getRealMetrics(displayMetrics)
    val payload = ScreenPayload(
      packageName = foregroundPackage,
      capturedAt = System.currentTimeMillis(),
      accessibilityElements = accessibilityElements,
      screenWidth = displayMetrics.widthPixels,
      screenHeight = displayMetrics.heightPixels,
      monitoringEpoch = epoch,
    )

    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      emitIfChanged(sequence, payload, emptyList(), "unavailable", null)
      return
    }

    takeScreenshot(sequence, payload)
  }

  private fun collectAccessibilityElements(root: AccessibilityNodeInfo): List<ScreenElementData> {
    val elements = mutableListOf<ScreenElementData>()
    val pendingNodes = ArrayDeque<AccessibilityNodeInfo>()
    var visitedNodes = 0
    pendingNodes.add(root)

    while (pendingNodes.isNotEmpty() && visitedNodes < maxNodes) {
      val node = pendingNodes.removeFirst()
      visitedNodes += 1
      val bounds = Rect()
      node.getBoundsInScreen(bounds)

      if (!bounds.isEmpty) {
        val common = ScreenElementData(
          text = "",
          bounds = bounds,
          source = "accessibility",
          className = node.className?.toString(),
          resourceId = node.viewIdResourceName,
        )
        node.text?.toString()?.trim()?.takeIf(String::isNotEmpty)?.let {
          elements.add(common.copy(text = it))
        }
        node.contentDescription?.toString()?.trim()?.takeIf(String::isNotEmpty)?.let {
          if (it != node.text?.toString()?.trim()) {
            elements.add(common.copy(text = it))
          }
        }
      }

      for (index in 0 until node.childCount) {
        if (visitedNodes + pendingNodes.size >= maxNodes) break
        node.getChild(index)?.let(pendingNodes::addLast)
      }
    }
    return elements
  }

  private fun takeScreenshot(sequence: Long, payload: ScreenPayload) {
    takeScreenshot(
      Display.DEFAULT_DISPLAY,
      mainExecutor,
      object : AccessibilityService.TakeScreenshotCallback {
        override fun onSuccess(screenshot: ScreenshotResult) {
          if (
            sequence != analysisSequence ||
            payload.monitoringEpoch != ScreenMonitorSettings.epoch(this@AccessibilityScreenService) ||
            !ScreenMonitorSettings.isMonitoring(this@AccessibilityScreenService) ||
            !isTargetForeground(payload.packageName)
          ) {
            screenshot.hardwareBuffer.close()
            return
          }

          val bitmap = try {
            Bitmap.wrapHardwareBuffer(screenshot.hardwareBuffer, screenshot.colorSpace)
              ?.copy(Bitmap.Config.ARGB_8888, false)
          } finally {
            screenshot.hardwareBuffer.close()
          }

          if (bitmap == null) {
            emitIfChanged(sequence, payload, emptyList(), "failed", "Could not read screenshot")
            return
          }

          payload.screenWidth = bitmap.width
          payload.screenHeight = bitmap.height
          processOcr(sequence, payload, bitmap)
        }

        override fun onFailure(errorCode: Int) {
          emitIfChanged(
            sequence,
            payload,
            emptyList(),
            "failed",
            "Screenshot capture failed (code $errorCode)",
          )
        }
      },
    )
  }

  private fun processOcr(sequence: Long, payload: ScreenPayload, bitmap: Bitmap) {
    val task: Task<Text> = recognizer.process(InputImage.fromBitmap(bitmap, 0))
    task
      .addOnSuccessListener { result ->
        val elements = result.textBlocks.flatMap { block ->
          block.lines.mapNotNull { line ->
            val bounds = line.boundingBox ?: return@mapNotNull null
            val text = line.text.trim()
            if (text.isEmpty()) return@mapNotNull null
            ScreenElementData(
              text = text,
              bounds = bounds,
              source = "ocr",
              confidence = line.confidence.takeIf { it >= 0f },
            )
          }
        }
        emitIfChanged(sequence, payload, elements, "complete", null)
      }
      .addOnFailureListener { error ->
        emitIfChanged(
          sequence,
          payload,
          emptyList(),
          "failed",
          error.localizedMessage ?: "Text recognition failed",
        )
      }
      .addOnCompleteListener {
        bitmap.recycle()
      }
  }

  private fun emitIfChanged(
    sequence: Long,
    payload: ScreenPayload,
    ocrElements: List<ScreenElementData>,
    ocrStatus: String,
    ocrError: String?,
  ) {
    if (
      sequence != analysisSequence ||
      payload.monitoringEpoch != ScreenMonitorSettings.epoch(this) ||
      !ScreenMonitorSettings.isMonitoring(this) ||
      !isTargetForeground(payload.packageName)
    ) {
      return
    }

    val elements = payload.accessibilityElements + ocrElements
    val fingerprint = fingerprint(payload.packageName, elements, ScreenMonitorSettings.epoch(this))
    if (fingerprint == lastFingerprint) return
    lastFingerprint = fingerprint

    ScreenMonitorEventEmitter.emit(
      Arguments.createMap().apply {
        putString("packageName", payload.packageName)
        putDouble("capturedAt", payload.capturedAt.toDouble())
        putInt("screenWidth", payload.screenWidth)
        putInt("screenHeight", payload.screenHeight)
        putArray("accessibilityElements", payload.accessibilityElements.toWritableArray())
        putArray("ocrElements", ocrElements.toWritableArray())
        putString("ocrStatus", ocrStatus)
        if (ocrError != null) putString("ocrError", ocrError)
      },
    )
  }

  private fun fingerprint(
    packageName: String,
    elements: List<ScreenElementData>,
    epoch: Long,
  ): String {
    val content = buildString {
      append(packageName)
      append('|')
      append(epoch)
      elements.forEach { element ->
        append('|')
        append(element.source)
        append(':')
        append(element.text)
        append(':')
        append(element.bounds.coordinateKey())
      }
    }
    return MessageDigest.getInstance("SHA-256")
      .digest(content.toByteArray())
      .joinToString("") { "%02x".format(it) }
  }

  private fun isTargetForeground(expectedPackage: String): Boolean =
    TargetAppPackages.contains(expectedPackage) &&
      rootInActiveWindow?.packageName?.toString() == expectedPackage

  override fun onDestroy() {
    pendingAnalysis?.let(handler::removeCallbacks)
    removeFareSignalView()
    if (currentService === this) currentService = null
    recognizer.close()
    super.onDestroy()
  }

  private data class ScreenPayload(
    val packageName: String,
    val capturedAt: Long,
    val accessibilityElements: List<ScreenElementData>,
    var screenWidth: Int = 0,
    var screenHeight: Int = 0,
    val monitoringEpoch: Long,
  )

  private data class ScreenElementData(
    val text: String,
    val bounds: Rect,
    val source: String,
    val confidence: Float? = null,
    val className: String? = null,
    val resourceId: String? = null,
  ) {
    fun toWritableMap(): WritableMap = Arguments.createMap().apply {
      putString("text", text)
      putMap("bounds", Arguments.createMap().apply {
        putInt("left", bounds.left)
        putInt("top", bounds.top)
        putInt("right", bounds.right)
        putInt("bottom", bounds.bottom)
      })
      putString("source", source)
      confidence?.let { putDouble("confidence", it.toDouble()) }
      className?.let { putString("className", it) }
      resourceId?.let { putString("resourceId", it) }
    }
  }

  private fun List<ScreenElementData>.toWritableArray(): WritableArray =
    Arguments.createArray().apply {
      forEach { pushMap(it.toWritableMap()) }
    }

  private fun Rect.coordinateKey() = "$left,$top,$right,$bottom"

  companion object {
    private const val SCREEN_SETTLE_DELAY_MILLIS = 800L

    @Volatile
    var currentService: AccessibilityScreenService? = null
      private set
  }
}
