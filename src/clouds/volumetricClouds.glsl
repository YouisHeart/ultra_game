precision highp float;

in vec2 v_textureCoordinates;

uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler3D uNoiseTexture;

uniform float uTime;
uniform vec3 uWindOffset;
uniform float uCoverage;
uniform float uDensity;
uniform float uBaseHeight;
uniform float uThickness;
uniform float uScale;
uniform float uDetailStrength;
uniform float uDetailScale;
uniform float uAbsorption;
uniform float uSunIntensity;
uniform float uAmbient;
uniform float uPhaseG;
uniform float uPhaseStrength;
uniform float uJitter;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uSunDir;
uniform float uViewDistance;
uniform int uPrimarySteps;
uniform int uLightSteps;
uniform bool uDebug;

const float EARTH_RADIUS = 6378137.0;
const float PI = 3.141592653589793;

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// 几个通道分别是 4/8/16/32 周期的可平铺 3D 噪声，
// 在 shader 里按 0.5/0.25/0.125/0.0625 混合就得到 fbm。
float cloudFbm(vec3 p) {
  vec4 n = texture(uNoiseTexture, p);
  return (n.r * 0.5 + n.g * 0.25 + n.b * 0.125 + n.a * 0.0625) / 0.9375;
}

vec2 raySphere(vec3 ro, vec3 rd, float radius) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - radius * radius;
  float h = b * b - c;
  if (h < 0.0) {
    return vec2(1e30, -1e30);
  }
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

float sampleDensity(vec3 p, bool detail, float weather) {
  float altitude = length(p) - EARTH_RADIUS;
  float h = (altitude - uBaseHeight) / uThickness;
  if (h < 0.0 || h > 1.0) {
    return 0.0;
  }

  vec3 q = (p + uWindOffset) / uScale;
  q += vec3(0.0, uTime * 0.0015, 0.0);

  float base = cloudFbm(q);
  float threshold = mix(0.78, 0.16, uCoverage);
  float d = smoothstep(threshold, threshold + 0.24, base + (weather - 0.5) * 0.35);
  if (d <= 0.0001) {
    return 0.0;
  }

  // 底部和顶部收窄，形成积云的感觉
  float heightProfile = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.62, 1.0, h));
  d *= heightProfile;

  if (detail) {
    vec3 qd = q * (uScale / max(1.0, uDetailScale));
    qd += vec3(0.0, uTime * 0.02, 0.0);
    float det = cloudFbm(qd);
    d = clamp(d - det * uDetailStrength * (1.0 - 0.4 * d), 0.0, 1.0);
  }

  return d * uDensity;
}

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.0001);
  return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
}

float lightMarch(vec3 p, vec3 sunDir, float stepLen, float weather) {
  float opticalDepth = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= uLightSteps) {
      break;
    }
    vec3 lp = p + sunDir * ((float(i) + 0.5) * stepLen);
    opticalDepth += sampleDensity(lp, false, weather) * stepLen;
  }
  return opticalDepth;
}

vec4 renderClouds(vec3 ro, vec3 rd, float sceneDist, float depth) {
  float rBottom = EARTH_RADIUS + uBaseHeight;
  float rTop = rBottom + uThickness;

  vec2 topHit = raySphere(ro, rd, rTop);
  if (topHit.y < 0.0) {
    return vec4(0.0);
  }

  float tStart = max(topHit.x, 0.0);
  float tEnd = topHit.y;

  // 如果相机在云底以下，要从穿过云底的位置开始；如果在云层之上，要从云底截断
  float roLen = length(ro);
  vec2 bottomHit = raySphere(ro, rd, rBottom);
  if (roLen > rBottom) {
    if (bottomHit.x > 0.0 && bottomHit.x < bottomHit.y) {
      tEnd = min(tEnd, bottomHit.x);
    }
  } else {
    tStart = max(tStart, bottomHit.y);
  }

  if (tEnd <= tStart) {
    return vec4(0.0);
  }

  // 被地形/建筑挡住的部分不渲染云
  if (depth < 0.999999) {
    tEnd = min(tEnd, sceneDist);
  }
  // 限制最远渲染距离，远处的云淡出，避免地平线附近步长过大产生条纹
  tEnd = min(tEnd, uViewDistance);
  if (tEnd <= tStart) {
    return vec4(0.0);
  }

  int steps = max(1, uPrimarySteps);
  float dt = (tEnd - tStart) / float(steps);
  float jitter = hash13(vec3(gl_FragCoord.xy, 17.0));
  float t = tStart + dt * jitter * uJitter;

  vec3 sunDir = normalize(uSunDir);
  float cosTheta = dot(rd, sunDir);
  float phase = mix(1.0, hgPhase(cosTheta, uPhaseG) * 4.0 * PI, uPhaseStrength);

  // 用射线中点处的大尺度噪声做云量天气图
  vec3 midP = ro + rd * (0.5 * (tStart + tEnd));
  float weather = texture(
    uNoiseTexture,
    (midP + uWindOffset) / (uScale * 2.6) + vec3(11.7, 5.3, 9.1)
  ).r;

  vec3 skyColor = uSkyColor * uAmbient;
  float lightStep = uThickness / max(1.0, float(uLightSteps));

  vec3 scattered = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 128; i++) {
    if (i >= steps) {
      break;
    }

    vec3 p = ro + rd * t;
    float extinction = sampleDensity(p, true, weather);

    // 远处的云逐渐淡出
    float distanceFade = 1.0 - smoothstep(uViewDistance * 0.55, uViewDistance, t);
    extinction *= distanceFade;

    if (extinction > 0.00001) {
      float lightDepth = lightMarch(p, sunDir, lightStep, weather);
      float lightTrans = exp(-lightDepth * uAbsorption);
      float msTrans = exp(-lightDepth * uAbsorption * 0.25);

      float h = clamp((length(p) - EARTH_RADIUS - uBaseHeight) / uThickness, 0.0, 1.0);
      vec3 ambient = skyColor * mix(0.3, 1.0, h);

      // 直接光 + 多次散射近似：背光面由多次散射补亮，但仍有明暗层次
      vec3 sunLight = uSunColor * uSunIntensity * (lightTrans * phase + msTrans * 0.35);

      float stepTrans = exp(-extinction * dt);
      scattered += transmittance * (1.0 - stepTrans) * (ambient + sunLight);
      transmittance *= stepTrans;

      if (transmittance < 0.01) {
        break;
      }
    }

    t += dt;
  }

  return vec4(scattered, 1.0 - transmittance);
}

void main() {
  vec4 scene = texture(colorTexture, v_textureCoordinates);

  vec2 screen = gl_FragCoord.xy / czm_viewport.zw;
  float depth = czm_readDepth(depthTexture, screen);

  vec3 ro = czm_viewerPositionWC;
  vec2 ndc = screen * 2.0 - 1.0;
  vec4 eye = czm_inverseProjection * vec4(ndc, depth * 2.0 - 1.0, 1.0);
  eye /= eye.w;
  vec3 worldPos = (czm_inverseView * eye).xyz;
  vec3 rd = normalize(worldPos - ro);
  float sceneDist = length(worldPos - ro);

  vec4 cloud = renderClouds(ro, rd, sceneDist, depth);
  vec3 color = scene.rgb * (1.0 - cloud.a) + cloud.rgb;

  if (uDebug) {
    color = vec3(cloud.a);
  }

  out_FragColor = vec4(color, 1.0);
}
