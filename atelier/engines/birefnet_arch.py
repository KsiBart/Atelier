"""BiRefNet (Zheng Peng et al., MIT licence) for inference only: the network of ZhengPeng7/BiRefNet, trimmed to the
configuration its released weights use (Swin-L backbone, two-scale input, ASPPDeformable decoder, gradient attention).

Vendored from the repo's birefnet.py (commit e2bf8e4) instead of `trust_remote_code`: no downloaded code runs, and
no timm, kornia or einops. Module names match the checkpoint, so `load_state_dict(strict=True)` checks the port.
Swin Transformer: Copyright (c) 2021 Microsoft, MIT licence (Ze Liu, Yutong Lin, Yixuan Wei).
"""

import torch
import torch.nn as nn
import torch.nn.functional as F
from torchvision.ops import deform_conv2d

# --- Swin Transformer backbone (swin_v1_l) ------------------------------------------------------------------


class Mlp(nn.Module):
    def __init__(self, dim, hidden):
        super().__init__()
        self.fc1, self.act, self.fc2 = nn.Linear(dim, hidden), nn.GELU(), nn.Linear(hidden, dim)

    def forward(self, x):
        return self.fc2(self.act(self.fc1(x)))


def window_partition(x, ws):
    B, H, W, C = x.shape
    x = x.view(B, H // ws, ws, W // ws, ws, C)
    return x.permute(0, 1, 3, 2, 4, 5).contiguous().view(-1, ws, ws, C)


def window_reverse(windows, ws, H, W):
    B = int(windows.shape[0] / (H * W / ws / ws))
    x = windows.view(B, H // ws, W // ws, ws, ws, -1)
    return x.permute(0, 1, 3, 2, 4, 5).contiguous().view(B, H, W, -1)


class WindowAttention(nn.Module):
    def __init__(self, dim, ws, num_heads):
        super().__init__()
        self.ws, self.num_heads = ws, num_heads
        self.scale = (dim // num_heads) ** -0.5
        self.relative_position_bias_table = nn.Parameter(torch.zeros((2 * ws - 1) ** 2, num_heads))
        coords = torch.flatten(torch.stack(torch.meshgrid([torch.arange(ws), torch.arange(ws)], indexing="ij")), 1)
        rel = (coords[:, :, None] - coords[:, None, :]).permute(1, 2, 0).contiguous()
        rel[:, :, 0] += ws - 1
        rel[:, :, 1] += ws - 1
        rel[:, :, 0] *= 2 * ws - 1
        self.register_buffer("relative_position_index", rel.sum(-1))
        self.qkv = nn.Linear(dim, dim * 3)
        self.proj = nn.Linear(dim, dim)

    def forward(self, x, mask=None):
        B_, N, C = x.shape
        q, k, v = self.qkv(x).reshape(B_, N, 3, self.num_heads, C // self.num_heads).permute(2, 0, 3, 1, 4)
        attn = (q * self.scale) @ k.transpose(-2, -1)
        bias = self.relative_position_bias_table[self.relative_position_index.view(-1)].view(N, N, -1)
        attn = attn + bias.permute(2, 0, 1).contiguous().unsqueeze(0)
        if mask is not None:
            nW = mask.shape[0]
            attn = (attn.view(B_ // nW, nW, self.num_heads, N, N) + mask.unsqueeze(1).unsqueeze(0)).view(-1, self.num_heads, N, N)
        return self.proj((attn.softmax(-1) @ v).transpose(1, 2).reshape(B_, N, C))


class SwinTransformerBlock(nn.Module):
    def __init__(self, dim, num_heads, ws, shift):
        super().__init__()
        self.ws, self.shift = ws, shift
        self.norm1 = nn.LayerNorm(dim)
        self.attn = WindowAttention(dim, ws, num_heads)
        self.norm2 = nn.LayerNorm(dim)
        self.mlp = Mlp(dim, dim * 4)
        self.H = self.W = None

    def forward(self, x, mask):
        B, L, C = x.shape
        H, W, ws = self.H, self.W, self.ws
        shortcut = x
        x = self.norm1(x).view(B, H, W, C)
        pad_r, pad_b = (ws - W % ws) % ws, (ws - H % ws) % ws
        x = F.pad(x, (0, 0, 0, pad_r, 0, pad_b))
        _, Hp, Wp, _ = x.shape
        if self.shift:
            x = torch.roll(x, shifts=(-self.shift, -self.shift), dims=(1, 2))
        windows = self.attn(window_partition(x, ws).view(-1, ws * ws, C), mask=mask if self.shift else None)
        x = window_reverse(windows.view(-1, ws, ws, C), ws, Hp, Wp)
        if self.shift:
            x = torch.roll(x, shifts=(self.shift, self.shift), dims=(1, 2))
        x = shortcut + x[:, :H, :W, :].contiguous().view(B, H * W, C)
        return x + self.mlp(self.norm2(x))


class PatchMerging(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.reduction = nn.Linear(4 * dim, 2 * dim, bias=False)
        self.norm = nn.LayerNorm(4 * dim)

    def forward(self, x, H, W):
        B, L, C = x.shape
        x = F.pad(x.view(B, H, W, C), (0, 0, 0, W % 2, 0, H % 2))
        x = torch.cat([x[:, 0::2, 0::2], x[:, 1::2, 0::2], x[:, 0::2, 1::2], x[:, 1::2, 1::2]], -1).view(B, -1, 4 * C)
        return self.reduction(self.norm(x))


class BasicLayer(nn.Module):
    def __init__(self, dim, depth, num_heads, ws, downsample):
        super().__init__()
        self.ws, self.shift = ws, ws // 2
        self.blocks = nn.ModuleList([SwinTransformerBlock(dim, num_heads, ws, 0 if i % 2 == 0 else ws // 2) for i in range(depth)])
        self.downsample = PatchMerging(dim) if downsample else None

    def forward(self, x, H, W):
        ws, s = self.ws, self.shift
        Hp, Wp = -(-H // ws) * ws, -(-W // ws) * ws
        img_mask = torch.zeros((1, Hp, Wp, 1), device=x.device)
        cnt = 0
        for h in (slice(0, -ws), slice(-ws, -s), slice(-s, None)):
            for w in (slice(0, -ws), slice(-ws, -s), slice(-s, None)):
                img_mask[:, h, w, :] = cnt
                cnt += 1
        mw = window_partition(img_mask, ws).view(-1, ws * ws)
        mask = mw.unsqueeze(1) - mw.unsqueeze(2)
        mask = mask.masked_fill(mask != 0, -100.0).masked_fill(mask == 0, 0.0).to(x.dtype)
        for blk in self.blocks:
            blk.H, blk.W = H, W
            x = blk(x, mask)
        if self.downsample is None:
            return x, H, W, x, H, W
        return x, H, W, self.downsample(x, H, W), (H + 1) // 2, (W + 1) // 2


class PatchEmbed(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.dim = dim
        self.proj = nn.Conv2d(3, dim, kernel_size=4, stride=4)
        self.norm = nn.LayerNorm(dim)

    def forward(self, x):
        _, _, H, W = x.shape
        x = self.proj(F.pad(x, (0, -W % 4, 0, -H % 4)))
        Wh, Ww = x.shape[2:]
        return self.norm(x.flatten(2).transpose(1, 2)).transpose(1, 2).view(-1, self.dim, Wh, Ww)


class SwinTransformer(nn.Module):
    def __init__(self, embed_dim=192, depths=(2, 2, 18, 2), num_heads=(6, 12, 24, 48), ws=12):
        super().__init__()
        self.patch_embed = PatchEmbed(embed_dim)
        self.num_features = [embed_dim * 2**i for i in range(4)]
        self.layers = nn.ModuleList([BasicLayer(self.num_features[i], depths[i], num_heads[i], ws, i < 3) for i in range(4)])
        for i in range(4):
            self.add_module(f"norm{i}", nn.LayerNorm(self.num_features[i]))

    def forward(self, x):
        x = self.patch_embed(x)
        Wh, Ww = x.shape[2:]
        x = x.flatten(2).transpose(1, 2)
        outs = []
        for i, layer in enumerate(self.layers):
            x_out, H, W, x, Wh, Ww = layer(x, Wh, Ww)
            x_out = getattr(self, f"norm{i}")(x_out)
            outs.append(x_out.view(-1, H, W, self.num_features[i]).permute(0, 3, 1, 2).contiguous())
        return tuple(outs)


# --- decoder ------------------------------------------------------------------------------------------------


class DeformableConv2d(nn.Module):
    def __init__(self, cin, cout, k, padding):
        super().__init__()
        self.padding = padding
        self.offset_conv = nn.Conv2d(cin, 2 * k * k, k, 1, padding)
        self.modulator_conv = nn.Conv2d(cin, k * k, k, 1, padding)
        self.regular_conv = nn.Conv2d(cin, cout, k, 1, padding, bias=False)

    def forward(self, x):
        return deform_conv2d(x, self.offset_conv(x), self.regular_conv.weight, self.regular_conv.bias,
                             padding=self.padding, mask=2.0 * torch.sigmoid(self.modulator_conv(x)))


class _ASPPModuleDeformable(nn.Module):
    def __init__(self, cin, planes, k, padding):
        super().__init__()
        self.atrous_conv = DeformableConv2d(cin, planes, k, padding)
        self.bn = nn.BatchNorm2d(planes)
        self.relu = nn.ReLU(inplace=True)

    def forward(self, x):
        return self.relu(self.bn(self.atrous_conv(x)))


class ASPPDeformable(nn.Module):
    def __init__(self, cin, sizes=(1, 3, 7)):
        super().__init__()
        planes = 256
        self.aspp1 = _ASPPModuleDeformable(cin, planes, 1, 0)
        self.aspp_deforms = nn.ModuleList([_ASPPModuleDeformable(cin, planes, k, k // 2) for k in sizes])
        self.global_avg_pool = nn.Sequential(nn.AdaptiveAvgPool2d((1, 1)), nn.Conv2d(cin, planes, 1, bias=False),
                                             nn.BatchNorm2d(planes), nn.ReLU(inplace=True))
        self.conv1 = nn.Conv2d(planes * (2 + len(sizes)), cin, 1, bias=False)
        self.bn1 = nn.BatchNorm2d(cin)
        self.relu = nn.ReLU(inplace=True)

    def forward(self, x):
        x1 = self.aspp1(x)
        x5 = F.interpolate(self.global_avg_pool(x), size=x1.shape[2:], mode="bilinear", align_corners=True)
        return self.relu(self.bn1(self.conv1(torch.cat((x1, *[a(x) for a in self.aspp_deforms], x5), dim=1))))


class BasicDecBlk(nn.Module):
    def __init__(self, cin, cout, inter=64):
        super().__init__()
        self.conv_in = nn.Conv2d(cin, inter, 3, 1, padding=1)
        self.relu_in = nn.ReLU(inplace=True)
        self.dec_att = ASPPDeformable(inter)
        self.conv_out = nn.Conv2d(inter, cout, 3, 1, padding=1)
        self.bn_in = nn.BatchNorm2d(inter)
        self.bn_out = nn.BatchNorm2d(cout)

    def forward(self, x):
        return self.bn_out(self.conv_out(self.dec_att(self.relu_in(self.bn_in(self.conv_in(x))))))


class BasicLatBlk(nn.Module):
    def __init__(self, cin, cout):
        super().__init__()
        self.conv = nn.Conv2d(cin, cout, 1, 1, 0)

    def forward(self, x):
        return self.conv(x)


class SimpleConvs(nn.Module):
    def __init__(self, cin, cout, inter=64):
        super().__init__()
        self.conv1 = nn.Conv2d(cin, inter, 3, 1, 1)
        self.conv_out = nn.Conv2d(inter, cout, 3, 1, 1)

    def forward(self, x):
        return self.conv_out(self.conv1(x))


def image2patches(x, ref):
    """b c (hg h) (wg w) -> b (c hg wg) h w, with the grid from ref's size (einops' rearrange in the original)."""
    b, c, H, W = x.shape
    hg, wg = H // ref.shape[-2], W // ref.shape[-1]
    return x.view(b, c, hg, H // hg, wg, W // wg).permute(0, 1, 2, 4, 3, 5).reshape(b, c * hg * wg, H // hg, W // wg)


class Decoder(nn.Module):
    def __init__(self, ch):
        super().__init__()
        self.ipt_blk5 = SimpleConvs(2**10 * 3, ch[0] // 8)
        self.ipt_blk4 = SimpleConvs(2**8 * 3, ch[0] // 8)
        self.ipt_blk3 = SimpleConvs(2**6 * 3, ch[1] // 8)
        self.ipt_blk2 = SimpleConvs(2**4 * 3, ch[2] // 8)
        self.ipt_blk1 = SimpleConvs(2**0 * 3, ch[3] // 8)
        self.decoder_block4 = BasicDecBlk(ch[0] + ch[0] // 8, ch[1])
        self.decoder_block3 = BasicDecBlk(ch[1] + ch[0] // 8, ch[2])
        self.decoder_block2 = BasicDecBlk(ch[2] + ch[1] // 8, ch[3])
        self.decoder_block1 = BasicDecBlk(ch[3] + ch[2] // 8, ch[3] // 2)
        self.conv_out1 = nn.Sequential(nn.Conv2d(ch[3] // 2 + ch[3] // 8, 1, 1, 1, 0))
        self.lateral_block4 = BasicLatBlk(ch[1], ch[1])
        self.lateral_block3 = BasicLatBlk(ch[2], ch[2])
        self.lateral_block2 = BasicLatBlk(ch[3], ch[3])
        # training-only heads, kept so the checkpoint loads strictly
        self.conv_ms_spvn_4 = nn.Conv2d(ch[1], 1, 1, 1, 0)
        self.conv_ms_spvn_3 = nn.Conv2d(ch[2], 1, 1, 1, 0)
        self.conv_ms_spvn_2 = nn.Conv2d(ch[3], 1, 1, 1, 0)
        for i, c in ((4, ch[1]), (3, ch[2]), (2, ch[3])):
            setattr(self, f"gdt_convs_{i}", nn.Sequential(nn.Conv2d(c, 16, 3, 1, 1), nn.BatchNorm2d(16), nn.ReLU(inplace=True)))
            setattr(self, f"gdt_convs_pred_{i}", nn.Sequential(nn.Conv2d(16, 1, 1, 1, 0)))
            setattr(self, f"gdt_convs_attn_{i}", nn.Sequential(nn.Conv2d(16, 1, 1, 1, 0)))

    def _ipt(self, blk, x, ref):
        return blk(F.interpolate(image2patches(x, ref), size=ref.shape[2:], mode="bilinear", align_corners=True))

    def forward(self, x, x1, x2, x3, x4):
        up = lambda t, ref: F.interpolate(t, size=ref.shape[2:], mode="bilinear", align_corners=True)  # noqa: E731
        p = self.decoder_block4(torch.cat((x4, self._ipt(self.ipt_blk5, x, x4)), 1))
        p = p * self.gdt_convs_attn_4(self.gdt_convs_4(p)).sigmoid()
        p = up(p, x3) + self.lateral_block4(x3)
        p = self.decoder_block3(torch.cat((p, self._ipt(self.ipt_blk4, x, p)), 1))
        p = p * self.gdt_convs_attn_3(self.gdt_convs_3(p)).sigmoid()
        p = up(p, x2) + self.lateral_block3(x2)
        p = self.decoder_block2(torch.cat((p, self._ipt(self.ipt_blk3, x, p)), 1))
        p = p * self.gdt_convs_attn_2(self.gdt_convs_2(p)).sigmoid()
        p = up(p, x1) + self.lateral_block2(x1)
        p = up(self.decoder_block1(torch.cat((p, self._ipt(self.ipt_blk2, x, p)), 1)), x)
        return self.conv_out1(torch.cat((p, self._ipt(self.ipt_blk1, x, p)), 1))


class BiRefNet(nn.Module):
    """x: (B, 3, 1024, 1024), ImageNet-normalised RGB -> mask logits (B, 1, 1024, 1024)."""

    def __init__(self):
        super().__init__()
        self.bb = SwinTransformer()
        ch = [c * 2 for c in (1536, 768, 384, 192)]  # two input scales concatenated
        cxt = ch[1:][::-1]
        self.squeeze_module = nn.Sequential(BasicDecBlk(ch[0] + sum(cxt), ch[0]))
        self.decoder = Decoder(ch)

    def forward(self, x):
        H, W = x.shape[2:]
        half = self.bb(F.interpolate(x, size=(H // 2, W // 2), mode="bilinear", align_corners=True))
        xs = [torch.cat([a, F.interpolate(b, size=a.shape[2:], mode="bilinear", align_corners=True)], dim=1)
              for a, b in zip(self.bb(x), half)]
        x1, x2, x3, x4 = xs
        x4 = torch.cat([*(F.interpolate(t, size=x4.shape[2:], mode="bilinear", align_corners=True) for t in (x1, x2, x3)), x4], dim=1)
        return self.decoder(x, x1, x2, x3, self.squeeze_module(x4))
