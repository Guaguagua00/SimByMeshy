# Text-to-SimReady Demo：架构设计草案

> 文档状态：Draft v0.1（待审核）  
> 更新时间：2026-07-31  
> 当前阶段只定义产品与技术框架，不创建项目或实现代码。

## 1. 背景与目标

参考 [Rigyd](https://rigyd.com/) 的产品闭环，构建一个从自然语言描述生成 simulation-ready 单体刚性资产的 Demo：

1. 用户输入物品描述及可选真实尺寸；
2. 在用户原始提示词后确定性追加固定的构图/重建约束，调用 ModelScope Z-Image 生成适合 3D 重建的物品图；
3. 调用 Meshy Image-to-3D API 生成带纹理的 3D 模型；
4. 清洗、定向模型，读取 Meshy 输出模型的原始包围盒尺寸并生成标准化多视角渲染；
5. 调用 ModelScope Qwen-VL，结合原始文本、生成图、多视角图、Meshy 包围盒与类别先验，联合判断真实尺寸、物体语义和表面材质；
6. 根据 VLM 尺寸估计求取几何缩放系数，再从受控物理材料库获取密度、摩擦系数、恢复系数及不确定性范围；
7. 用 CoACD 生成凸分解碰撞网格，并以凸包集合的合并体积作为质量计算体积；
8. 依据 CoACD 凸包并集体积与材料密度计算质量、质心和惯性张量；
9. 导出并验证 MJCF 和 OpenUSD 资产包。

Demo 的核心价值是展示一条可解释、可追踪、可重试的自动化流水线，而不是承诺仅凭单张图像获得测量级物理真实性。

## 2. 范围

### 2.1 MVP 范围

- 单个、静态、刚性、非透明日常物品；
- 文本输入；真实尺寸由 Qwen-VL 与类别先验自动估计，不接收用户质量覆盖；
- 单张斜角多表面物品图生成，再执行 Image-to-3D；
- GLB 作为内部视觉资产主格式；
- Blender 无界面渲染标准化多视角图；
- 单一主材质或少量材质区域的物理属性估计；
- CoACD 多凸包碰撞体；
- MJCF 与 USDA/USD 输出；
- 基于 Three.js 的本地网页展示阶段进度、预览、物理参数及下载链接；
- 本地网页提供视觉模型、CoACD 碰撞体、约 1 m 高度跌落仿真三个查看模式；
- 全自动执行至导出，不设置图像、尺度、材料或物理参数的人工确认/修改节点。

### 2.2 暂不支持

- 关节、可变形体、布料、流体、毛发和绳索；
- 从外观可靠推断内部结构、空心厚度或真实质量；
- 自动生成可操作关节、抓取点或语义部件分割；
- 场景/世界生成与多物体装配；
- 自动保证跨 MuJoCo、Isaac Sim、Gazebo 完全一致的接触行为；
- 训练级大规模并发、租户计费及企业权限体系。

## 3. 关键原则与风险边界

### 3.1 几何与物理分离

- `visual mesh`：保留纹理和较高细节，仅用于显示；
- `collision mesh`：由 CoACD 产生的多个凸包，仅用于碰撞；
- `inertial model`：基于统一尺度后的封闭几何和材料密度计算；
- 三者应使用相同的局部坐标系、原点、单位与变换。

### 3.2 VLM 不直接“发明”物理数值

VLM 输出应是结构化的材质候选、部位、置信度和可见证据，例如 `glazed ceramic / 0.78`。服务端再从版本化材料库映射：

- 密度 `kg/m³`；
- 静摩擦/动摩擦的建议范围；
- 恢复系数范围；
- 数据来源和适用接触面。

注意：摩擦是材料对的接触属性，并非物体孤立属性。Demo 可存储“物体材料默认值”，导出时针对默认地面材料生成组合值，并明确组合规则。

### 3.3 尺度是必需输入或显式估计

单张生成图不能可靠确定绝对尺度，但 Qwen-VL 可以综合物品类别、文本语义、生成图、多视角图和 Meshy 原始包围盒给出带区间的真实尺寸估计。尺度来源优先级：

1. 文本中明确给出的尺寸；
2. Qwen-VL 多模态尺寸估计与类别先验范围；
3. 无可靠先验时使用类别默认尺寸或归一化尺寸，并把结果标记为 `estimated_low_confidence`。

需区分两个尺寸概念：`meshy_bbox_raw` 是生成模型坐标中的几何尺寸，`estimated_real_dimensions` 是 VLM 推断的现实世界尺寸。系统根据两者计算统一缩放系数。若三个轴的比例冲突，默认使用保形的单一 scale，并将轴向偏差写入告警；MVP 不对模型执行非均匀拉伸，以免破坏形状、纹理和物理真实性。

所有质量、质心和惯性计算必须发生在尺度确定之后。任何尺度变更都应使碰撞体、质量属性和导出结果失效并重新计算。

### 3.4 所有推断保留溯源与不确定性

每个字段至少记录：`value`、`unit`、`source`、`confidence`、`range`、`decision_rule`。UI 不应把估算值展示为测量值。

## 4. 用户流程

1. 用户输入“一个带把手的白色陶瓷马克杯”；
2. 系统自动将固定构图约束追加到原始提示词；
3. 系统生成适合单图 3D 重建的斜角多表面视图并自动进入下一阶段；
4. 系统异步生成 3D 模型，提取 Meshy 输出包围盒并展示 GLB；
5. 系统生成多视角图，由 Qwen-VL 联合推断真实尺寸、材质与物理参数候选；
6. 系统自动根据材料密度和缩放后 mesh 体积计算质量，并生成摩擦、恢复系数、质心与惯量；
7. 系统生成碰撞凸包并提供视觉叠加预览；
8. 系统运行导出验证；
9. 用户在 Three.js 本地页面切换查看视觉模型、碰撞凸包和约 1 m 跌落效果；
10. 用户下载 `MJCF.zip`、`OpenUSD.zip` 或完整审计包。

全流程不提供人工介入确认。低置信度或异常由确定性的自动策略处理：可安全降级时继续并写入告警；无法满足导出门槛时自动进入 `FAILED`，保留失败阶段和原因。

## 5. 总体架构

```mermaid
flowchart LR
    UI[Web UI / 3D Viewer] --> API[API & Job Service]
    API --> DB[(PostgreSQL)]
    API --> OBJ[(S3-compatible Storage)]
    API --> Q[Redis Queue]
    Q --> ORCH[Pipeline Orchestrator]
    ORCH --> PE[Deterministic Prompt Appender]
    PE --> ZI[ModelScope Z-Image]
    ORCH --> M3D[Meshy Image-to-3D]
    ORCH --> GEO[Geometry Worker\nTrimesh + Blender]
    ORCH --> VLM[ModelScope Qwen-VL\nScale & Material Estimator]
    VLM --> MAT[(Versioned Material DB)]
    ORCH --> COL[CoACD Worker]
    ORCH --> EXP[MJCF / OpenUSD Exporter]
    EXP --> VAL[Validation Workers\nMuJoCo + USD]
    ORCH --> OBJ
    API --> UI
```

### 5.1 推荐 Demo 技术栈

| 层 | 建议 | 职责 |
|---|---|---|
| 前端 | 本地 React/Vite + Three.js + Rapier.js | 表单、进度、三种 3D 模式、参数编辑、下载与浏览器跌落演示 |
| API | FastAPI + Pydantic | 鉴权、任务 CRUD、参数校验、签名下载地址 |
| 编排 | Celery/RQ + Redis（MVP） | 阶段依赖、重试、超时、取消、幂等 |
| 元数据 | PostgreSQL | 任务状态、推断结果、审计记录、材料库版本 |
| 文件 | MinIO/S3 | 输入图、模型、纹理、渲染图、导出包、报告 |
| 几何 | Trimesh | 快速检查、单位/包围盒、体积/质心/惯量、格式辅助 |
| 渲染 | Blender CLI (`--background`) | 稳定导入 GLB、PBR 多视角渲染、必要的网格修复/导出 |
| 碰撞 | CoACD Python | 三角网格近似凸分解 |
| 导出 | `mujoco` Python、`pxr` OpenUSD | 生成并重新加载验证目标资产 |

多视角渲染推荐 Blender 而非只用 Trimesh：前者对 PBR 材质、灯光、透明和相机控制更完整；Trimesh 保留为轻量几何分析工具。

### 5.2 Three.js 本地交互页面

前端以可本地启动的 Vite 应用交付，通过 `localhost` 访问后端，不依赖远端网页托管。Three.js 使用 `GLTFLoader` 加载视觉 GLB 和碰撞体 GLB；浏览器物理演示建议使用 Rapier.js。页面共用同一套相机、灯光、单位和规范化变换，并提供三个互斥模式：

| 模式 | 展示内容 | 交互与要求 |
|---|---|---|
| 模型模式 | Meshy 纹理视觉模型 | 轨道旋转、缩放、复位、网格/包围盒/坐标轴开关，显示真实尺寸标尺 |
| 碰撞体模式 | 半透明视觉模型 + 分色 CoACD 凸包 | 可逐凸包显隐、高亮，显示凸包数量、三角数和碰撞误差 |
| 跌落模式 | 刚体碰撞模型、视觉模型与 ground | 物体最低点初始离 ground 约 `1.0 m`，支持播放、暂停、单步、重置和慢放，展示速度/姿态/接触状态 |

跌落模式使用导出前同一组质量、质心、惯量、摩擦和恢复系数初始化刚体，ground 使用明确记录的默认材质。视觉模型跟随刚体位姿，实际碰撞由 CoACD 凸包 compound collider 完成。固定 timestep（建议 `1/60 s`）并限制最大子步数，避免页面帧率改变物理结果。

浏览器仿真用于快速交互预览，不作为最终物理验收标准。最终报告仍以 MuJoCo 和目标 USD runtime 的服务端验证为准，因为 Rapier 与 MuJoCo/PhysX 的接触求解器、材料组合规则可能不同。

### 5.3 资产信息与验证面板

参照审核范例，桌面端采用“左侧/中部 3D 视口 + 右侧固定信息面板”的布局。移动端信息面板折叠到视口下方。右侧面板不是装饰性摘要，而是 `AssetSpec + validation_report + VLM inference` 的可追溯视图，并在三种 3D 模式间保持可见。

```text
┌────────────────────────────────────┬──────────────────────────┐
│                                    │ PASS / WARN / FAIL       │
│                                    ├──────────────────────────┤
│          Three.js 3D View          │ Mass & Dimensions        │
│                                    ├──────────────────────────┤
│  [Model] [Collision] [Drop Test]   │ Geometry                 │
│                                    ├──────────────────────────┤
│                                    │ Contact Properties       │
│                                    ├──────────────────────────┤
│                                    │ Dynamics                 │
│                                    ├──────────────────────────┤
│                                    │ Materials (Qwen-VL)      │
└────────────────────────────────────┴──────────────────────────┘
```

#### 顶部验证状态

- 总状态：`PASS / WARN / FAIL / PROCESSING`；
- 显示通过、失败、警告检查项数量，例如 `61 / 0 / 0`；
- 点击状态展开检查明细，包括规则 ID、检测值、阈值和修复建议；
- 状态来自服务端验证报告，前端不能自行把缺失数据判断为 PASS。

#### Mass & Dimensions

| 字段 | 展示方式 | 数据来源 |
|---|---|---|
| Mass | 主数值，默认 `kg` | CoACD 凸包集合并集体积 × 材料密度 |
| Mass composition | 横向堆叠条，显示各材料对总质量的贡献 | 多材料体积/占比与密度计算 |
| Dimensions | `X × Y × Z m`，可切换 cm | 最终米制 visual mesh bbox |
| Volume | `m³` 与便于阅读的 `cm³` | 缩放后 processing mesh；注明 solid/shell/approx |
| Surface area | `m²` 与 `cm²` | 缩放后三角网格 |
| Scale source | user / text / Qwen-VL / category prior | `ScaleDecision` |
| Scale confidence | 百分比与低置信度标记 | Qwen-VL 与尺度决策结果 |

尺寸旁提供“原始 Meshy bbox / 最终真实尺寸”对比弹层。质量条必须区分材料质量贡献，不使用无法解释的任意配色。若空心厚度未知，Volume 和 Mass 显示 `estimated` 警告。

#### Geometry

- visual mesh 三角形数量；
- visual mesh 顶点数量；
- visual mesh/submesh 数量；
- 连通组件数量；
- collision hull 数量；
- collision 总三角形数；
- watertight / manifold / normals 状态；
- 视觉网格体积与凸包并集体积的误差百分比。

在碰撞体模式点击 `collision hulls` 行，应联动视口显示全部凸包；点击单个 hull 可在视口高亮，并显示其顶点数、面数、体积和局部 bbox。

#### Contact Properties

- Static friction；
- Dynamic friction；
- Restitution；
- MuJoCo torsional friction 与 rolling friction（折叠高级项）；
- 当前 counter material，例如 `default concrete ground`；
- 材料组合规则及数值来源。

这些值需同时显示 nominal value 和可展开的估计范围。修改 ground 材料后，预览接触参数与跌落模式应重置并重新初始化。

#### Dynamics

- Center of mass：`x / y / z`，单位 m；
- Inertia：默认显示主惯量 `Ixx / Iyy / Izz`，单位 `kg·m²`；
- 展开后显示完整 3×3 惯性张量和主轴姿态；
- Body type：dynamic rigid body；
- Gravity 与跌落初始高度；
- 当前仿真速度、角速度、姿态和接触数量（仅跌落模式实时更新）。

模型/碰撞体模式中可打开质心标记和惯量椭球；跌落模式下标记随刚体同步运动。

#### Materials（Qwen-VL）

每个 VLM 材料候选使用独立卡片：

- 规范材料名及 `canonical_material_id`；
- 颜色标识与估计覆盖率/体积占比；
- 对应语义区域，例如 `body`、`handle`、`rubber foot`；
- 可见证据和来源视角；
- 密度范围及 nominal density；
- solid / shell / coating 类型；
- 推测壁厚（若存在）及单位；
- Qwen-VL confidence：high/medium/low 与原始百分比；
- 推断模型、材料库版本和自动决策状态。

材料百分比总和应规范化为 100%。对于“涂层 + 基材”这类层叠关系，不能把二者作为互斥体积占比简单相加，应显示为 `substrate` 与 `coating` 层级。点击材料卡片时，若已有区域映射则在模型上高亮；若只有整物体级推断，应明确显示 `global estimate`，不得伪造局部分割。

#### 信息表现规则

- 所有字段使用 SI 作为内部单位，UI 可显示便于阅读的换算单位；
- 估算字段使用 `≈` 或 `estimated`，文本中明确给出的约束标记为 `prompt provided`；
- hover/click 展示 `source、confidence、range、model/version、decision_rule`；
- 缺失值显示 `Unknown`，不能显示 `0`；
- 上游阶段自动重试或重新生成后，受影响的质量、惯量、碰撞与验证状态立即标记 stale，重新计算完成前禁止显示 PASS；
- 面板支持导出为 `asset_report.json` 和可读的 HTML/PDF 报告（PDF 可作为后续增强项）。

## 6. 流水线与状态机

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> PROMPT_ENHANCING
    PROMPT_ENHANCING --> IMAGE_GENERATING
    IMAGE_GENERATING --> MODEL_GENERATING
    MODEL_GENERATING --> GEOMETRY_NORMALIZING
    GEOMETRY_NORMALIZING --> MULTIVIEW_RENDERING
    MULTIVIEW_RENDERING --> SCALE_MATERIAL_INFERRING
    SCALE_MATERIAL_INFERRING --> GEOMETRY_SCALING
    GEOMETRY_SCALING --> COLLISION_BUILDING
    COLLISION_BUILDING --> PHYSICS_RESOLVING
    PHYSICS_RESOLVING --> EXPORTING
    EXPORTING --> VALIDATING
    VALIDATING --> SUCCEEDED
    state FAILED
```

任一执行态都可进入 `FAILED` 或 `CANCELLED`。流程中不存在等待人工确认的状态。外部 API 步骤保存 provider task ID，支持轮询/SSE 后恢复，不因 Web 请求断开而丢失。

### 6.1 阶段定义

| 阶段 | 输入 | 输出 | 主要检查 |
|---|---|---|---|
| Prompt Append | 原始文本、固定模板 | 最终图像 prompt | 不调用 AI、不改写或删除原始提示词，仅追加固定内容 |
| Z-Image | 最终图像 prompt | PNG/JPEG 斜角多表面物品图 | 单物体、完整入镜、纯净表面、无遮挡、无文字水印 |
| Meshy | 图像 URL/data URI | GLB、OBJ、纹理、provider task ID | 状态成功、文件可下载、纹理存在 |
| Normalize | GLB、尺度约束 | 规范化 GLB、几何报告 | 单位米、Z-up、落地面、原点、三角面、法线、连通分量 |
| Render | 规范化 GLB | 6~8 视角图、可选材质/法线图 | 固定相机和灯光、完整包围盒 |
| Scale & Material Infer | 原图、多视角图、文本、Meshy bbox、类别先验 | 真实尺寸区间、材质候选、区域、置信度、语义标签 | Qwen-VL JSON Schema 校验、比例一致性、低置信度回退 |
| Geometry Scale | Meshy bbox、VLM/用户真实尺寸 | 米制缩放因子、规范化 GLB | 保形缩放、尺度来源、尺寸残差 |
| CoACD | 清洗并缩放后的三角网格 | 多个凸包 OBJ/GLB、凸包并集体积 | 凸性、数量/面数限制、包围误差、重叠体积处理 |
| Physics Resolve | CoACD 凸包集合、材质候选、材料库 | 密度、质量、COM、惯量、摩擦、恢复系数 | 单位、范围、正定惯量、溯源 |
| Export | 视觉/碰撞/物理数据 | MJCF 包、USD 包、manifest | 路径、坐标、材质绑定、相对引用 |
| Validate | 完整资产包 | 验证报告与缩略图 | 目标解析器加载、掉落测试、资源完整性 |

## 7. Prompt 固定追加设计

本阶段不调用 AI 生成或改写提示词。系统必须完整保留用户输入，只在其后追加固定的视角、构图、背景和画质要求，避免二次生成造成物品身份、材质或结构发生语义漂移。

固定模板按当前需求定义为：

```python
PROMPT_APPEND = (
    "Angled 3D view of one {object}, centered, no cropping, "
    "no occlusion, isolated product photo, placed horizontally, "
    "no surroundings, high-quality appearance, vivid colors, "
    "on a plain clean surface, 3D style revealing multiple surfaces"
)
```

拼接规则：

```python
appended_constraints = PROMPT_APPEND.format(object=object_name)
final_prompt = f"{original_prompt.strip()}, {appended_constraints}"
```

其中 `original_prompt` 保持原文；`object_name` 优先使用表单中单独填写的对象名称。若没有独立对象名称，直接使用经过首尾空白清理的原始提示词填充 `{object}`，不再调用模型抽取或改写。为避免用户输入中的 `{}` 被当成格式符，只对固定模板执行 `format`。

需要保存以下审计字段：

- `original_prompt`：用户输入原文；
- `prompt_append_template`：固定模板及版本；
- `object_name`：用于 `{object}` 的原始值及其来源；
- `appended_constraints`：渲染后的追加内容；
- `final_prompt`：实际发送给 Z-Image 的完整文本；
- Z-Image 模型名、seed、分辨率、请求参数和 provider task ID。

当前模板要求的是 `Angled 3D view`，用于呈现多个表面，并非严格的正交正视图。若后续确实需要严格正视图，应新增另一个显式模板（例如 `FRONT_VIEW_PROMPT_APPEND`）并由用户选择视图模式，不应让 AI 临时改写模板。若 Z-Image API 的实际参数或返回协议变化，只修改 provider adapter，不修改上述拼接语义。

## 8. 外部 API 适配

### 8.1 ModelScope Z-Image Adapter

职责：鉴权、请求构造、异步状态查询、结果下载、错误归一化、限流和成本记录。接口抽象：

```text
submit_image(prompt, negative_prompt, seed, aspect_ratio) -> provider_task_id
get_image_task(provider_task_id) -> status, progress, outputs, error
```

实施前必须用账号实际可见的 ModelScope Inference API 文档/控制台确认模型 ID、endpoint、鉴权头、分辨率、异步协议和配额；这些属于配置，不写死在业务代码。

### 8.2 Meshy Adapter

使用 `POST /openapi/v1/image-to-3d` 创建任务，保存返回 task ID；通过任务查询或 SSE 获取进度。输入图片可为公开 URL 或 base64 data URI。成功后立即归档 GLB/OBJ/纹理，因为供应商返回的签名 URL 会过期。

建议请求 PBR 纹理；是否启用 remesh、目标面数与模型版本放入 job 配置和 manifest。所有回调/轮询处理必须幂等。

### 8.3 ModelScope Qwen-VL Adapter

Qwen-VL 同时承担尺寸估计与材质识别。输入包括：

- 用户原始描述、固定追加模板、最终图像 prompt 及对象名称；
- Z-Image 生成的斜角多表面物品图；
- Blender 生成的 6~8 张多视角图/contact sheet；
- Meshy 原始模型的 `bbox_xyz`、最长轴、轴比例和单位状态；
- 服务端检索出的类别典型尺寸范围与允许的材料 ID 列表。

接口抽象：

```text
infer_scale_and_materials(images, object_context, meshy_geometry_stats,
                          category_priors, material_candidates)
  -> estimated_dimensions, scale_confidence, materials, evidence, warnings
```

具体 Qwen-VL 型号、ModelScope model ID、推理 endpoint 和多图限制由配置决定。实现阶段应选择账号当前可用、支持多图理解和结构化输出的 Qwen-VL Instruct 模型，并用 JSON Schema 在服务端严格校验返回值。Qwen-VL 失败或置信度不足时，自动回退到类别尺寸/材料先验；没有可用先验时任务失败，不进入人工审核。

## 9. 几何标准化与多视角渲染

### 9.1 标准坐标约定

- 内部长度单位：米；
- 内部坐标：右手系、Z-up；
- 物体视觉正面：约定朝 `-Y`，`+Z` 为上；
- 根节点原点：水平包围盒中心与最低点投影的交点；
- 资产导出时记录从源坐标到规范坐标的 4×4 变换。

### 9.2 网格预检与修复

- 展开/审计场景节点变换，合并或保留子网格映射；
- 移除退化面、重复面和孤立小组件；
- 校正法线、三角化；
- 检查 watertight、self-intersection、非流形边和负体积；
- 视觉网格不做破坏性强修复；另建用于体积与 CoACD 的 processing mesh；
- 若无法可靠封闭，则质量/惯量降级为近似并标记告警。

### 9.3 渲染集合

建议输出 `front/right/back/left/top/bottom/front_3q/back_3q` 共 8 张，固定：

- 透明或中性背景；
- 正交相机或长焦弱透视；
- 三点柔光与一致曝光；
- 相机距离由包围球自适应；
- 另输出带视角标签的 contact sheet 给 VLM；
- 可选输出 clay render，减少纹理伪影对材质/形状判断的干扰。

## 10. 材质与物理属性推断

### 10.1 Qwen-VL 输出 Schema（示意）

```json
{
  "object_category": "mug",
  "rigidity": "rigid",
  "dimensions": {
    "estimated_m": {"x": 0.12, "y": 0.085, "z": 0.10},
    "min_m": {"x": 0.10, "y": 0.075, "z": 0.085},
    "max_m": {"x": 0.14, "y": 0.10, "z": 0.12},
    "confidence": 0.66,
    "evidence": ["typical household mug proportions", "visible handle-to-body ratio"]
  },
  "materials": [
    {
      "region": "body_and_handle",
      "canonical_material_id": "ceramic.glazed",
      "relationship": "substrate",
      "estimated_fraction": 1.0,
      "construction": "shell",
      "estimated_thickness_m": 0.004,
      "visible_evidence": ["glossy white surface", "thick rigid rim"],
      "confidence": 0.78
    }
  ],
  "construction": {"hollow": true, "wall_thickness_m": null},
  "auto_decision": "accepted_with_warning",
  "warnings": ["wall thickness is not observable"]
}
```

Qwen-VL 只能选择服务端给定的 `canonical_material_id` 枚举，不能自由输出最终密度。无法区分时返回多个候选，不强行确定。尺寸必须同时返回点估计、上下界、置信度和证据，禁止只返回一个无来源数值。

### 10.2 Meshy 尺寸与真实尺寸校准

1. Trimesh 读取 Meshy GLB 的场景变换并计算 `meshy_bbox_raw`；
2. 将 bbox 轴映射到规范坐标，记录当前轴比例；
3. 将 Qwen-VL 的尺寸候选和类别先验做范围检查；
4. 文本中存在明确尺寸时作为硬约束，否则采用置信度最高的 VLM/类别融合估计；
5. 用对应轴尺寸比计算候选 scale，取稳健中心值得到统一 scale；
6. 缩放 visual mesh 与 processing mesh 后重新计算 bbox、体积、CoM 和惯量；
7. 尺寸残差超阈值或置信度过低时自动使用类别默认值并标记 WARN；若无安全回退值则进入 `FAILED`。

建议保存 `scale_decision.json`，包含 Meshy bbox、Qwen-VL 返回、类别先验、用户覆盖、最终 scale 和决策理由。

### 10.3 材料库 Schema

```text
material_id, display_name, density_min/max/nominal_kg_m3,
static_friction_min/max, dynamic_friction_min/max,
restitution_min/max, roughness_prior, applicable_counter_material,
temperature_condition, source_reference, source_version
```

首版可维护 20~40 个常用材料类别。摩擦数据至少区分默认接触面（如橡胶/木材/金属对混凝土地面），不要把视觉 roughness 直接等同为摩擦系数。

### 10.4 质量与惯性

- 单一材料：`mass = coacd_union_volume × material_density`；
- 材料密度来自 Qwen-VL 分类后匹配的版本化材料库，Qwen-VL 不直接生成密度数值；
- `coacd_union_volume` 在真实尺度确定并完成 CoACD 后计算。不能直接把各 hull 体积相加，因为凸包可能相互重叠；优先计算凸包布尔并集体积，布尔后端不可用时使用确定性体素并集近似，并记录分辨率与误差范围；
- 多材料且存在有效区域映射时，按各区域覆盖的凸包并集体积积分；只有材料比例而无几何分区时，使用体积加权等效密度 `ρ_eff = Σ(fraction × density)`，再计算 `mass = coacd_union_volume × ρ_eff`；
- MVP 不接受用户质量覆盖。CoACD 是碰撞近似，可能填充凹槽或空腔，因此同时展示原 processing mesh 体积、CoACD 并集体积及体积膨胀率，并把质量标记为基于碰撞体的估算；
- 质心和惯性也基于相同的 CoACD 凸包并集质量分布计算，避免质量、COM、惯量采用不同几何基准；输出主惯量与主轴姿态，同时保留完整惯性张量供验证。

## 11. CoACD 碰撞网格

输入必须是三角网格。建议参数化：`threshold`、`max_convex_hull`、`preprocess_mode`、`resolution`、`seed`，并记录版本。若使用 real metric 模式，必须在尺度确定后运行。

质量门槛建议：

- 每个输出组件均为凸且可加载；
- 凸包数量不超过默认上限（例如 32，可配置）；
- 总碰撞面数和包体积膨胀率低于阈值；
- 碰撞体不得与视觉网格发生明显坐标偏移；
- 同时保存可视化叠加图和 `collision_report.json`；
- 对近似盒/球/柱体可在后续版本加入 primitive fitting，MVP 统一使用 CoACD。

## 12. 导出设计

### 12.1 统一中间表示 AssetSpec

MJCF 与 USD 不应各自重新推断数据，而应消费同一个版本化 `AssetSpec`：

```json
{
  "schema_version": "0.1",
  "asset_id": "asset_xxx",
  "name": "ceramic_mug",
  "units": {"length": "meter", "mass": "kilogram"},
  "up_axis": "Z",
  "dimensions_m": {"x": 0.12, "y": 0.085, "z": 0.10},
  "scale": {
    "meshy_bbox_raw": [1.20, 0.85, 1.00],
    "uniform_scale_to_meter": 0.10,
    "source": "qwen_vl_estimate",
    "confidence": 0.66
  },
  "visual_mesh": "visual/model.glb",
  "collision_meshes": ["collision/hull_000.obj"],
  "collision_preview": "collision/collision_compound.glb",
  "geometry": {
    "triangles": 48000,
    "vertices": 28000,
    "visual_meshes": 1,
    "connected_components": 1,
    "collision_hulls": 12,
    "collision_triangles": 864,
    "volume_m3": 0.00032,
    "surface_area_m2": 0.06967,
    "watertight": true
  },
  "physics": {
    "mass_kg": 0.34,
    "center_of_mass_m": [0, 0, 0.052],
    "inertia_kg_m2": [0.0009, 0.0009, 0.0006],
    "static_friction": 0.50,
    "dynamic_friction": 0.42,
    "restitution": 0.15
  },
  "provenance": {},
  "validation_summary": {"status": "PASS", "passed": 61, "failed": 0, "warnings": 0},
  "warnings": []
}
```

### 12.2 MJCF 包

```text
mjcf/
  model.xml
  meshes/visual.obj
  meshes/collision_000.obj
  textures/...
  asset_manifest.json
  validation_report.json
```

- 一个自由刚体 body；
- visual geom 设置为不参与接触，collision geoms 设置为不渲染或使用碰撞分组；
- 每个 CoACD hull 对应一个 mesh geom；
- 显式写入 `inertial` 的 mass、COM、主惯量与姿态；
- `friction` 三元组正确区分滑动、扭转、滚动摩擦；
- 资产路径使用相对路径。

### 12.3 OpenUSD 包

```text
usd/
  asset.usda (或 .usd)
  geometry/visual.usdc
  geometry/collision.usdc
  textures/...
  asset_manifest.json
  validation_report.json
```

- Stage 设置 `metersPerUnit = 1`、`upAxis = Z`；
- 根 Xform 应用 `UsdPhysicsRigidBodyAPI` 与 `UsdPhysicsMassAPI`；
- collision prim 应用 `UsdPhysicsCollisionAPI`；
- 物理材质使用 `UsdPhysicsMaterialAPI`，记录 static/dynamic friction、restitution、density；
- visual 与 collision prim 分离，collision 设为 guide/invisible；
- 若以已分解凸包显式存储，不依赖接收端再次执行 `convexDecomposition`。

USD 是描述与交换格式，`UsdPhysics` schema 本身不是物理引擎；最终仍需在目标运行时验证。

## 13. API 草案

| Method | Path | 用途 |
|---|---|---|
| `POST` | `/api/v1/jobs` | 创建文本到 SimReady 任务 |
| `GET` | `/api/v1/jobs/{id}` | 查询状态、阶段、进度、告警 |
| `POST` | `/api/v1/jobs/{id}/resume` | 从失效阶段继续 |
| `POST` | `/api/v1/jobs/{id}/cancel` | 取消任务 |
| `GET` | `/api/v1/jobs/{id}/events` | SSE 推送阶段进度 |
| `GET` | `/api/v1/assets/{id}` | 获取资产元数据和预览 |
| `GET` | `/api/v1/assets/{id}/viewer-manifest` | 获取 Three.js 三模式所需 GLB、碰撞体和物理参数 |
| `POST` | `/api/v1/assets/{id}/exports` | 生成指定格式/参数的导出 |
| `GET` | `/api/v1/exports/{id}/download` | 获取短期签名下载地址 |

创建任务请求示意：

```json
{
  "prompt": "一个带把手的白色陶瓷马克杯",
  "mode": "automatic",
  "outputs": ["mjcf", "usd"]
}
```

## 14. 核心数据与存储

### 14.1 主要实体

- `Job`：用户请求、当前状态、阶段、进度、错误；
- `StageRun`：每阶段输入哈希、参数、尝试次数、日志、耗时和费用；
- `Artifact`：对象存储 key、类型、哈希、大小、生产阶段；
- `Inference`：VLM 原始结构化输出和置信度；
- `ScaleDecision`：Meshy bbox、Qwen-VL 尺寸区间、类别先验、最终缩放与残差；
- `PhysicalPropertySet`：数值、范围、单位、材料密度来源和自动决策规则；
- `AssetVersion`：不可变的 AssetSpec 版本；
- `Export`：格式、生成器版本、验证状态和下载包。

### 14.2 幂等与缓存

- 阶段缓存键：规范化输入哈希 + provider/model 版本 + 参数；
- 外部 API 创建操作使用本地幂等记录，避免重试重复扣费；
- 下载后计算 SHA-256，所有导出 manifest 固定文件哈希；
- 上游产物或配置版本变化时只自动重跑受影响的依赖阶段。

## 15. 错误处理、可观测性与安全

### 15.1 错误分类

- `USER_INPUT_INVALID`：描述或尺寸不合法；
- `PROVIDER_RATE_LIMITED / PROVIDER_FAILED / PROVIDER_TIMEOUT`；
- `ASSET_DOWNLOAD_EXPIRED`：重新查询供应商任务或使用已归档副本；
- `MESH_INVALID / SCALE_UNRESOLVED / INERTIA_INVALID`；
- `COLLISION_DECOMPOSITION_FAILED`；
- `EXPORT_INVALID / TARGET_RUNTIME_LOAD_FAILED`。

仅对瞬态错误做指数退避和抖动；几何确定性失败不盲目重试。UI 展示用户可执行的恢复动作。

### 15.2 可观测性

- 全链路 `job_id / stage_run_id / provider_task_id`；
- 阶段耗时、成功率、重试次数、API 花费、资产大小、凸包数量；
- 结构化日志避免记录 API key 和完整 base64；
- 保存每阶段版本、参数和输入输出哈希，支持复现。

### 15.3 安全

- API keys 仅在服务端 secret manager/环境变量中；
- 不把 `api_key` 目录或密钥内容纳入产物、日志和前端；
- 下载第三方资源时做域名/协议限制、大小限制、MIME 与内容校验，防 SSRF；
- Blender/几何处理放在隔离 worker，限制 CPU、内存、时长和文件系统；
- 对上传/生成文件做路径净化，禁止归档穿越与任意脚本执行；
- 使用短期签名 URL，并设定源图和资产的数据保留策略。

## 16. 自动验证与验收标准

### 16.1 几何验证

- 视觉与碰撞网格均可解析，顶点/面索引合法；
- 坐标轴、单位、包围盒和落地点满足约定；
- 质量 > 0，惯量有限、正值并满足基本三角不等式；
- 所有碰撞组件为凸，数量和复杂度在阈值内；
- 纹理和相对路径完整，无外部失效引用。

### 16.2 运行时验证

- `mujoco.MjModel.from_xml_path()` 可加载 MJCF；
- MuJoCo 冒烟测试：资产从小高度落到平面，若干仿真步内无 NaN/爆炸；
- OpenUSD Stage 可打开，关键 Physics API、单位、材质绑定和引用存在；
- 可选 Isaac Sim/PhysX 验证独立作为增强项，不能仅用 USD 语法校验替代。

### 16.3 Demo 产品验收

- 用户能从一段中文/英文文本完成一次全链路；
- 任务刷新页面后仍可恢复并看到阶段进度；
- 任一外部 API 失败能显示明确原因并从失败阶段重试；
- 用户能查看原图、3D、碰撞叠加、材质证据和物理参数来源；
- 本地 Three.js 页面能在模型、碰撞体、约 1 m 跌落三个模式间切换；
- 跌落模式支持播放、暂停、单步、重置，且视觉模型与 compound collider 位姿同步；
- 信息面板完整展示验证状态、质量/尺寸/体积/表面积、几何复杂度、碰撞属性、质心、惯量和 Qwen-VL 材料卡片；
- 面板所有估算值均显示来源、范围与置信度，缺失值不得以零代替；
- 点击碰撞统计或材料卡片能与 3D 视口联动高亮（仅在真实存在区域映射时）；
- 材料分类、密度、尺度或 mesh 体积变化后，质量、惯量和导出会自动重新生成；
- MJCF 与 USD 压缩包都包含 manifest 和验证报告。

## 17. 实施拆分（审核后）

### Phase 0：Spike

- 用固定图片打通 ModelScope Z-Image 与 Meshy 的真实账号协议；
- 验证 Meshy GLB 在 Blender/Trimesh 中的坐标、材质和纹理表现；
- 用 3 个固定模型打通 CoACD、MJCF、USD 和运行时加载；
- 确认部署环境能安装 Blender、CoACD、MuJoCo 与 OpenUSD Python。

### Phase 1：离线 Happy Path

- 单个 Python pipeline；
- 固定材料表；
- 本地文件产物；
- 生成完整 AssetSpec、MJCF、USD 和验证报告。

### Phase 2：Web Demo

- FastAPI + 队列 + 对象存储 + 本地 Vite/Three.js Web UI；
- 阶段状态、SSE、自动重试和失败恢复；
- 3D/碰撞预览、Rapier.js 跌落模式与参数编辑。

### Phase 3：可靠性

- 缓存、超时、成本预算、provider 限流；
- 材料库溯源与更多基准资产；
- Isaac Sim 验证、质量评分和批量回归。

## 18. 建议测试集

首版用 8~12 个形状与材料差异明显的单体物品：木箱、橡胶球、铝罐、陶瓷杯、塑料收纳盒、玻璃瓶、钢制扳手、泡沫块。暂时排除透明玻璃作为默认 happy path，可作为失败/低置信度测试。

每个基准样本记录人工测量的尺寸和质量；摩擦与恢复系数使用范围而非单点“真值”。比较：尺度误差、体积误差、质量区间覆盖、碰撞包体积膨胀、凸包数量、导出加载成功率和总耗时。

## 19. 待审核决策

1. Demo 首要目标运行时是 MuJoCo、Isaac Sim，还是两者同等优先？
2. Qwen-VL 尺寸估计低于何种置信度自动回退到类别默认尺寸？建议阈值 `< 0.7`。
3. Qwen-VL 已指定走 ModelScope；具体模型版本是否仍做成可配置 adapter？建议是，避免模型下线或多图/结构化能力变化。
4. 首版多材料只有比例、没有几何区域分割时，是否接受等效密度法？当前草案建议接受并标记估算。
5. 是否需要输出 Isaac Lab/Isaac Sim 特有 schema，而不仅是标准 `UsdPhysics`？
6. 目标部署是本地单机（含 Blender）还是容器/云端 worker？这会影响 OpenUSD、GPU 和队列设计。
7. 对单资产允许的 Meshy/API 预算、最大耗时和凸包数量上限是多少？

## 20. 参考资料

- [Rigyd：SimReady 产品流程与输出](https://rigyd.com/)
- [Meshy Image-to-3D API](https://docs.meshy.ai/en/api/image-to-3d)
- [ModelScope：Z-Image 模型页](https://www.modelscope.cn/models/Tongyi-MAI/Z-Image/summary)
- [ModelScope：Qwen-VL 模型页](https://modelscope.cn/models/qwen/Qwen-VL/summary)
- [CoACD 官方仓库与 Python 用法](https://github.com/SarahWeiii/CoACD)
- [OpenUSD Physics Schema](https://openusd.org/release/api/usd_physics_page_front.html)
- [MuJoCo MJCF XML Reference](https://mujoco.readthedocs.io/en/stable/XMLreference.html)
- [Blender Python API](https://docs.blender.org/api/current/)
- [Trimesh 文档](https://trimesh.org/)
- [Three.js GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html)
- [Rapier JavaScript 文档](https://rapier.rs/docs/user_guides/javascript/getting_started_js/)

## 21. 本轮审核建议

建议本轮优先确认以下四项，确认后再进入项目创建：

1. MVP 支持范围和明确不支持项；
2. 是否强制尺度输入，以及空心物体的质量估算策略；
3. 目标运行时优先级和 USD schema 范围；
4. 全自动模式下低置信度、非 watertight mesh 和无材料先验时的失败/降级阈值。
